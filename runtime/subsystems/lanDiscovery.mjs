import dgram from 'node:dgram'
import os from 'node:os'

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.').map((n) => Number(n))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 0
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3]) >>> 0
}

function intToIpv4(num) {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.')
}

function getLocalIpv4Info() {
  const ifaces = os.networkInterfaces()
  const localIps = new Set()
  const broadcasts = new Set(['255.255.255.255'])
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family !== 'IPv4' || info.internal) continue
      localIps.add(info.address)
      const ipInt = ipv4ToInt(info.address)
      const maskInt = ipv4ToInt(info.netmask)
      if (ipInt && maskInt) {
        const bcast = ((ipInt & maskInt) | (~maskInt >>> 0)) >>> 0
        broadcasts.add(intToIpv4(bcast))
      }
    }
  }
  return { localIps, broadcastTargets: Array.from(broadcasts) }
}

/**
 * Broadcasts UDP discovery packets on the LAN and collects EasyRemote signaling server beacons.
 */
export async function discoverLanSignalingServers({
  accountId = '',
  timeoutMs = 1500,
  discoveryPort = 9447,
  localPort = 9446,
} = {}) {
  const cleanAccount = String(accountId || '').trim()
  const { localIps, broadcastTargets } = getLocalIpv4Info()
  const found = new Map()
  const startedAt = Date.now()

  const upsertServer = (entry) => {
    const key = `${entry.isLocalHost ? 'localhost' : entry.host}:${entry.port}`
    const prev = found.get(key)
    if (!prev) {
      found.set(key, entry)
      return
    }
    found.set(key, {
      ...prev,
      ...entry,
      rttMs: Math.min(prev.rttMs, entry.rttMs),
      sameAccountMatch: Boolean(prev.sameAccountMatch || entry.sameAccountMatch),
      onlineAccounts: Array.from(new Set([...(prev.onlineAccounts || []), ...(entry.onlineAccounts || [])])),
      clients: Math.max(prev.clients || 0, entry.clients || 0),
    })
  }

  const localHealthPromise = (async () => {
    const t0 = Date.now()
    try {
      const res = await fetch(`http://127.0.0.1:${localPort}/health`, {
        signal: AbortSignal.timeout(500),
      })
      if (!res.ok) return
      const body = await res.json().catch(() => ({}))
      const lanIps = Array.isArray(body.lanIps) ? body.lanIps : []
      upsertServer({
        url: `ws://127.0.0.1:${localPort}`,
        host: lanIps[0] || '127.0.0.1',
        port: Number(body.port || localPort),
        hostname: os.hostname(),
        rttMs: Math.max(1, Date.now() - t0),
        clients: Number(body.clients || 0),
        onlineAccounts: [],
        sameAccountMatch: false,
        requiresAuth: false,
        isLocalHost: true,
      })
    } catch {
      // local signaling daemon not running
    }
  })()

  const udpPromise = new Promise((resolve) => {
    let settled = false
    const sock = dgram.createSocket('udp4')
    const finish = () => {
      if (settled) return
      settled = true
      try {
        sock.close()
      } catch {
        // ignore close error
      }
      resolve()
    }

    const timer = setTimeout(finish, Math.max(400, Number(timeoutMs) || 1500))
    let secondTimer = null

    sock.on('error', () => {
      clearTimeout(timer)
      if (secondTimer) clearTimeout(secondTimer)
      finish()
    })

    sock.on('message', (buf, rinfo) => {
      let msg
      try {
        msg = JSON.parse(buf.toString('utf8'))
      } catch {
        return
      }
      if (msg?.type !== 'easyremote:beacon') return
      const port = Number(msg.port || localPort)
      const lanIps = Array.isArray(msg.lanIps) ? msg.lanIps : []
      const fromLocal =
        rinfo.address === '127.0.0.1' ||
        localIps.has(rinfo.address) ||
        lanIps.some((ip) => localIps.has(ip))
      const host = fromLocal ? lanIps[0] || Array.from(localIps)[0] || '127.0.0.1' : rinfo.address
      const onlineAccounts = Array.isArray(msg.onlineAccounts) ? msg.onlineAccounts : []
      const sameAccountMatch = Boolean(
        msg.sameAccountMatch || (cleanAccount && onlineAccounts.includes(cleanAccount))
      )
      const rttMs = Math.max(1, Date.now() - (Number(msg.ts) || startedAt))
      upsertServer({
        url: fromLocal ? `ws://127.0.0.1:${port}` : `ws://${host}:${port}`,
        host,
        port,
        hostname: String(msg.hostname || host),
        rttMs,
        clients: Number(msg.clients || 0),
        onlineAccounts,
        sameAccountMatch,
        requiresAuth: Boolean(msg.requiresAuth),
        isLocalHost: fromLocal,
      })
    })

    sock.bind(0, () => {
      try {
        sock.setBroadcast(true)
      } catch {
        // ignore
      }
      const sendBurst = () => {
        const pkt = Buffer.from(
          JSON.stringify({
            type: 'easyremote:discover',
            accountId: cleanAccount,
            ts: Date.now(),
          })
        )
        for (const target of broadcastTargets) {
          sock.send(pkt, discoveryPort, target)
        }
      }
      sendBurst()
      secondTimer = setTimeout(sendBurst, 280)
    })
  })

  await Promise.all([localHealthPromise, udpPromise])

  const servers = Array.from(found.values()).sort((a, b) => {
    if (Boolean(a.sameAccountMatch) !== Boolean(b.sameAccountMatch)) {
      return a.sameAccountMatch ? -1 : 1
    }
    if (Boolean(a.isLocalHost) !== Boolean(b.isLocalHost)) {
      return a.isLocalHost ? -1 : 1
    }
    if ((a.clients > 0) !== (b.clients > 0)) {
      return a.clients > 0 ? -1 : 1
    }
    return a.rttMs - b.rttMs
  })

  return { ok: true, servers }
}
