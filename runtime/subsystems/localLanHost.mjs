import crypto from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import os from 'node:os'
import { WebSocketServer, WebSocket } from 'ws'
import { collectDirectConnectEndpoints } from '../../shared/directConnect.mjs'
import { getLocalIpv4Info } from './lanDiscovery.mjs'

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('payload_too_large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('invalid_json'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(body)
}

/**
 * Embedded per-device LAN peer listener + passive UDP discovery responder + lightweight WS signaling hub.
 * Enables out-of-the-box LAN AirDrop-style discovery & direct connections without running a separate server.
 */
export class LocalLanHost {
  constructor({
    deviceName = os.hostname(),
    osName = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
    publicKeyHex = '',
    fingerprint = '',
    workspaceId = '',
    accountId = '',
    allowLanDiscovery = true,
    peerTrust = null,
    configStore = null,
    onPairingCompleted = null,
  } = {}) {
    this.deviceName = String(deviceName || os.hostname())
    this.osName = String(osName || 'macos')
    this.publicKeyHex = String(publicKeyHex || '')
    this.fingerprint = String(fingerprint || '')
    this.workspaceId = String(workspaceId || '')
    this.accountId = String(accountId || '')
    this.allowLanDiscovery = Boolean(allowLanDiscovery)
    this.peerTrust = peerTrust
    this.configStore = configStore
    this.onPairingCompleted = onPairingCompleted

    this.server = null
    this.wss = null
    this.udpBeacon = null
    this.port = 0
    this.discoveryPort = 9447
    this.running = false
    this.externalServerDetected = false

    this.wsPeers = new Map() // clientId -> { ws, meta }
    this.activePairCodes = new Map() // normalizedCode -> { code, expiresAt }
  }

  getLanIps() {
    const { localIps } = getLocalIpv4Info()
    return Array.from(localIps).sort((a, b) =>
      a.startsWith('192.168.') ? -1 : b.startsWith('192.168.') ? 1 : a.localeCompare(b)
    )
  }

  setMetadata(patch = {}) {
    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      this.deviceName = patch.deviceName.trim()
    }
    if (typeof patch.osName === 'string' && patch.osName.trim()) {
      this.osName = patch.osName.trim()
    }
    if (typeof patch.publicKeyHex === 'string') {
      this.publicKeyHex = patch.publicKeyHex
    }
    if (typeof patch.fingerprint === 'string') {
      this.fingerprint = patch.fingerprint
    }
    if (typeof patch.workspaceId === 'string') {
      this.workspaceId = patch.workspaceId
    }
    if (typeof patch.accountId === 'string') {
      this.accountId = patch.accountId
    }
    if (typeof patch.allowLanDiscovery === 'boolean') {
      this.allowLanDiscovery = patch.allowLanDiscovery
    }
  }

  pruneExpiredPairCodes() {
    const now = Date.now()
    for (const [key, item] of this.activePairCodes.entries()) {
      if (!item || item.expiresAt <= now) {
        this.activePairCodes.delete(key)
      }
    }
  }

  createPairingCode({ ttlMs = 5 * 60 * 1000 } = {}) {
    this.pruneExpiredPairCodes()
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    const pick = (n) => {
      const bytes = crypto.randomBytes(n)
      let out = ''
      for (let i = 0; i < n; i++) out += chars[bytes[i] % chars.length]
      return out
    }
    const code = `PLRS-${pick(4)}-${pick(4)}`
    const expiresAt = Date.now() + ttlMs
    this.activePairCodes.set(code, { code, expiresAt })
    const hostIp = this.getLanIps()[0] || '127.0.0.1'
    const port = this.port || 9446
    return {
      ok: true,
      code,
      expiresAt,
      hostIp,
      port,
      pairUri: `polaris-pair://${hostIp}:${port}/${code}`,
    }
  }

  async claimRemotePairingCode({
    host,
    port = 9446,
    code,
    devicePublicKeyHex = this.publicKeyHex,
    deviceName = this.deviceName,
    deviceOs = this.osName,
    timeoutMs = 5000,
  } = {}) {
    const cleanHost = String(host || '').replace(/^\[|\]$/g, '').trim()
    if (!cleanHost) return { ok: false, error: '缺少目标局域网主机地址' }
    const cleanCode = String(code || '').trim().toUpperCase()
    if (!cleanCode) return { ok: false, error: '请输入配对码' }
    const formattedHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost
    const url = `http://${formattedHost}:${Number(port) || 9446}/api/v1/lan/pair/claim`
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: cleanCode,
          devicePublicKeyHex,
          deviceName,
          deviceOs,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
      return json
    } catch (err) {
      return { ok: false, error: err?.message || '配对请求超时或无法连接到目标主机' }
    }
  }

  getPeersSnapshot() {
    return Array.from(this.wsPeers.values()).map(({ meta }) => ({
      ...meta,
      status: meta.status || 'online',
    }))
  }

  broadcastPeers() {
    const peers = this.getPeersSnapshot()
    const payload = JSON.stringify({ type: 'peers', peers })
    for (const { ws } of this.wsPeers.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload)
      }
    }
  }

  forwardToPeer(toClientId, payloadObj) {
    const target = this.wsPeers.get(String(toClientId || ''))
    if (!target || target.ws.readyState !== WebSocket.OPEN) return false
    target.ws.send(JSON.stringify(payloadObj))
    return true
  }

  handleWsMessage(clientId, msg) {
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'ping') {
      const sender = this.wsPeers.get(clientId)
      if (sender && sender.ws.readyState === WebSocket.OPEN) {
        sender.ws.send(JSON.stringify({ type: 'pong', ts: msg.ts || Date.now() }))
      }
      return
    }
    if (msg.type === 'register') {
      const entry = this.wsPeers.get(clientId)
      if (!entry) return
      entry.meta = {
        clientId,
        name: String(msg.name || this.deviceName).slice(0, 64),
        os: String(msg.os || 'macos'),
        codeId: String(msg.codeId || ''),
        accountId: String(msg.accountId || ''),
        allowSameAccountControl: msg.allowSameAccountControl !== false,
        macAddress: String(msg.macAddress || ''),
        publicKeyHex: String(msg.publicKeyHex || ''),
        fingerprint: String(msg.fingerprint || ''),
        workspaceId: String(msg.workspaceId || ''),
        directEndpoints: Array.isArray(msg.directEndpoints) ? msg.directEndpoints : [],
        runtime: String(msg.runtime || 'electron'),
        capabilities: msg.capabilities || {},
        specs: msg.specs || {},
        monitors: Array.isArray(msg.monitors) ? msg.monitors : [],
        ip: entry.meta?.ip || '127.0.0.1',
        status: 'online',
      }
      entry.ws.send(JSON.stringify({ type: 'registered', clientId }))
      this.broadcastPeers()
      return
    }

    if (msg.type === 'session:request') {
      const sender = this.wsPeers.get(clientId)
      const target = this.wsPeers.get(String(msg.toClientId || ''))
      if (!sender || !target) {
        this.forwardToPeer(clientId, {
          type: 'session:reject',
          sessionId: msg.sessionId,
          message: '目标设备当前不在线',
        })
        return
      }
      const sameAccount = Boolean(
        sender.meta.accountId && target.meta.accountId && sender.meta.accountId === target.meta.accountId
      )
      const sameWorkspace = Boolean(
        sender.meta.workspaceId &&
          target.meta.workspaceId &&
          sender.meta.workspaceId === target.meta.workspaceId
      )
      this.forwardToPeer(target.meta.clientId, {
        type: 'session:incoming',
        sessionId: msg.sessionId,
        fromClientId: clientId,
        fromName: sender.meta.name || msg.fromName || 'Polaris Peer',
        fromOs: sender.meta.os || msg.fromOs || 'macos',
        fromAccountId: sender.meta.accountId || '',
        fromPublicKeyHex: sender.meta.publicKeyHex || msg.peerAuth?.publicKeyHex || '',
        fromFingerprint: sender.meta.fingerprint || msg.peerAuth?.fingerprint || '',
        fromWorkspaceId: sender.meta.workspaceId || '',
        peerAuth: msg.peerAuth || null,
        mode: msg.mode || 'control',
        sameAccount,
        autoAccept: Boolean(sameAccount || sameWorkspace),
        isLanDirect: true,
        reason: msg.reason || 'confirmation',
      })
      return
    }

    if (msg.toClientId) {
      const forwarded = { ...msg, fromClientId: clientId }
      this.forwardToPeer(msg.toClientId, forwarded)
    }
  }

  async checkExistingServer(port) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(350),
      })
      if (!res.ok) return null
      const json = await res.json().catch(() => null)
      return json && json.ok ? json : null
    } catch {
      return null
    }
  }

  async bindHttpAndWs(candidatePorts) {
    for (const candidate of candidatePorts) {
      try {
        const boundPort = await new Promise((resolve, reject) => {
          const srv = http.createServer(async (req, res) => {
            if (req.method === 'OPTIONS') {
              res.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type',
              })
              res.end()
              return
            }
            const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${candidate || 9446}`)
            if (req.method === 'GET' && reqUrl.pathname === '/health') {
              sendJson(res, 200, {
                ok: true,
                service: 'polaris-local-lan',
                port: this.port,
                hostname: os.hostname(),
                deviceName: this.deviceName,
                os: this.osName,
                publicKeyHex: this.publicKeyHex,
                fingerprint: this.fingerprint,
                workspaceId: this.workspaceId,
                accountId: this.accountId,
                allowLanDiscovery: this.allowLanDiscovery,
                lanIps: this.getLanIps(),
                clients: this.wsPeers.size,
              })
              return
            }
            if (req.method === 'POST' && reqUrl.pathname === '/api/v1/lan/pair/claim') {
              try {
                const body = await readJsonBody(req)
                this.pruneExpiredPairCodes()
                const cleanCode = String(body.code || '').trim().toUpperCase()
                const pairEntry = this.activePairCodes.get(cleanCode)
                if (!pairEntry) {
                  sendJson(res, 404, { ok: false, error: '配对码无效或已过期，请刷新后重试' })
                  return
                }
                const devPub = String(body.devicePublicKeyHex || '').trim().toLowerCase()
                const devName = String(body.deviceName || 'Polaris Peer').trim()
                const devOs = String(body.deviceOs || 'macos').trim()
                if (!/^[a-f0-9]{64}$/.test(devPub)) {
                  sendJson(res, 400, { ok: false, error: '无效的设备 Ed25519 公钥' })
                  return
                }
                this.activePairCodes.delete(cleanCode)

                let trustedRec = null
                let inviteBundle = ''
                if (this.peerTrust) {
                  trustedRec = this.peerTrust.trustPeer({
                    publicKeyHex: devPub,
                    name: devName,
                    os: devOs,
                    source: 'lan-pairing',
                  })
                  const wsState = this.peerTrust.getWorkspaceState()
                  if (wsState?.configured && wsState.isAdmin && this.configStore) {
                    try {
                      const certRes = this.peerTrust.issueDeviceCertificate(
                        { devicePublicKeyHex: devPub, deviceName: devName, deviceOs: devOs },
                        { decryptSecret: this.configStore.decryptSecret }
                      )
                      inviteBundle = certRes?.inviteBundle || ''
                    } catch {
                      // non-fatal if CA key unavailable
                    }
                  }
                }

                this.onPairingCompleted?.({
                  deviceName: devName,
                  publicKeyHex: devPub,
                  fingerprint: trustedRec?.fingerprint || '',
                  inviteBundle,
                })

                sendJson(res, 200, {
                  ok: true,
                  hostName: this.deviceName,
                  hostOs: this.osName,
                  hostPublicKeyHex: this.publicKeyHex,
                  hostFingerprint: this.fingerprint,
                  workspaceId: this.workspaceId,
                  inviteBundle,
                })
              } catch (err) {
                sendJson(res, 400, { ok: false, error: err?.message || 'pair_claim_failed' })
              }
              return
            }
            sendJson(res, 404, { ok: false, error: 'not_found' })
          })

          const wss = new WebSocketServer({ server: srv })
          wss.on('connection', (ws, req) => {
            const clientId = `lan_${crypto.randomBytes(6).toString('hex')}`
            const remoteIp = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || '127.0.0.1'
            this.wsPeers.set(clientId, {
              ws,
              meta: { clientId, name: 'Polaris Peer', ip: remoteIp, status: 'online' },
            })
            ws.on('message', (buf, isBinary) => {
              if (isBinary) return
              try {
                const msg = JSON.parse(buf.toString('utf8'))
                this.handleWsMessage(clientId, msg)
              } catch {
                // ignore malformed JSON
              }
            })
            ws.on('close', () => {
              this.wsPeers.delete(clientId)
              this.broadcastPeers()
            })
            ws.on('error', () => {
              this.wsPeers.delete(clientId)
            })
          })

          srv.once('error', (err) => {
            try {
              wss.close()
            } catch {
              // ignore
            }
            reject(err)
          })
          srv.listen(candidate, '0.0.0.0', () => {
            const addr = srv.address()
            const p = typeof addr === 'object' && addr ? addr.port : candidate
            this.server = srv
            this.wss = wss
            this.port = p
            resolve(p)
          })
        })
        return boundPort
      } catch {
        // try next fallback port
      }
    }
    return 0
  }

  startUdpBeacon(discoveryPort) {
    return new Promise((resolve) => {
      try {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
        let settled = false
        const finish = (ok) => {
          if (settled) return
          settled = true
          resolve(ok)
        }
        sock.on('error', () => {
          try {
            sock.close()
          } catch {
            // ignore
          }
          if (this.udpBeacon === sock) this.udpBeacon = null
          finish(false)
        })
        sock.on('message', (buf, rinfo) => {
          if (!this.allowLanDiscovery) return
          let msg
          try {
            msg = JSON.parse(buf.toString('utf8'))
          } catch {
            return
          }
          if (msg?.type !== 'easyremote:discover') return
          const reqAccount = String(msg.accountId || '').trim()
          const sameAccountMatch = Boolean(reqAccount && this.accountId && reqAccount === this.accountId)
          const lanIps = this.getLanIps()
          const reply = Buffer.from(
            JSON.stringify({
              type: 'easyremote:beacon',
              service: 'easyremote-signaling',
              version: '1.0.7',
              hostname: os.hostname(),
              deviceName: this.deviceName,
              os: this.osName,
              port: this.port || 9446,
              lanIps,
              directEndpoints: collectDirectConnectEndpoints({
                port: this.port || 9446,
                interfaces: os.networkInterfaces(),
              }),
              publicKeyHex: this.publicKeyHex,
              fingerprint: this.fingerprint,
              workspaceId: this.workspaceId,
              accountId: this.accountId,
              clients: Math.max(1, this.wsPeers.size),
              onlineAccounts: this.accountId ? [this.accountId] : [],
              sameAccountMatch,
              requiresAuth: false,
              isPeerHost: true,
              ts: msg.ts || Date.now(),
            })
          )
          sock.send(reply, rinfo.port, rinfo.address)
        })
        sock.bind(discoveryPort, '0.0.0.0', () => {
          this.udpBeacon = sock
          const addr = sock.address()
          this.discoveryPort = typeof addr === 'object' && addr ? addr.port : discoveryPort
          finish(true)
        })
      } catch {
        resolve(false)
      }
    })
  }

  async start({ preferredPort = 9446, discoveryPort = 9447 } = {}) {
    if (this.running) return this.getStatus()
    const checkPort = preferredPort || 9446
    const existing = preferredPort === 0 ? null : await this.checkExistingServer(checkPort)
    if (existing) {
      this.externalServerDetected = true
      this.port = Number(existing.port || checkPort)
      this.running = true
      return this.getStatus()
    }
    const candidates = preferredPort === 0 ? [0] : [preferredPort, 9448, 9449, 9450, 9451, 9452]
    const boundPort = await this.bindHttpAndWs(candidates)
    if (boundPort > 0) {
      await this.startUdpBeacon(discoveryPort)
      this.running = true
    }
    return this.getStatus()
  }

  getStatus() {
    return {
      ok: true,
      running: this.running,
      externalServerDetected: this.externalServerDetected,
      port: this.port || 9446,
      discoveryPort: this.discoveryPort,
      allowLanDiscovery: this.allowLanDiscovery,
      lanIps: this.getLanIps(),
      deviceName: this.deviceName,
      fingerprint: this.fingerprint,
      clients: this.wsPeers.size,
    }
  }

  dispose() {
    this.running = false
    this.activePairCodes.clear()
    for (const { ws } of this.wsPeers.values()) {
      try {
        ws.close()
      } catch {
        // ignore
      }
    }
    this.wsPeers.clear()
    if (this.udpBeacon) {
      try {
        this.udpBeacon.close()
      } catch {
        // ignore
      }
      this.udpBeacon = null
    }
    if (this.wss) {
      try {
        this.wss.close()
      } catch {
        // ignore
      }
      this.wss = null
    }
    if (this.server) {
      try {
        this.server.close()
      } catch {
        // ignore
      }
      this.server = null
    }
  }
}
