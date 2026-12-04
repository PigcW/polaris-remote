import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadConfig, saveConfig } from '../shared/configStore.mjs'
import { evaluateStreamerPolicy } from '../shared/streamerPolicy.mjs'
import { DAEMON_SOCKET_PATH } from './daemon.mjs'
import { UdsRpcServer, callUdsRpc, resolveSocketPath } from './udsRpc.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const SERVICE_CONTROLLER_SOCK =
  process.env.EASYREMOTE_CONTROLLER_SOCK || resolveSocketPath('easyremote-agent-controller')
export const SERVICE_CONTROLLED_SOCK =
  process.env.EASYREMOTE_CONTROLLED_SOCK || resolveSocketPath('easyremote-agent-controlled')

/**
 * Mirrors UURemoteService (`com.uuremote.agent.controller` + `com.uuremote.agent.controlled`):
 * arbitrates controller/controlled state, supervises standalone host server if requested,
 * exposes CLI/automation RPCs, and maintains heartbeat links to EasyRemoteDaemon.
 */
export class EasyRemoteService {
  constructor({
    daemonSocketPath = DAEMON_SOCKET_PATH,
    controllerSock = SERVICE_CONTROLLER_SOCK,
    controlledSock = SERVICE_CONTROLLED_SOCK,
    signalBaseUrl = process.env.EASYREMOTE_SIGNAL_HTTP || 'http://127.0.0.1:9446',
  } = {}) {
    this.daemonSocketPath = daemonSocketPath
    this.signalBaseUrl = signalBaseUrl
    this.startedAt = Date.now()
    this.hostProcess = null
    this.hostStopping = false
    this.controllerState = { online: false, lastHeartbeat: 0 }
    this.controlledState = { online: false, lastHeartbeat: 0, codeId: '', allowAssist: true }
    this.sessions = new Map()

    const commonHandlers = {
      'service:echo': async ({ msg }) => ({
        ok: true,
        echo: msg ?? 'pong',
        pid: process.pid,
        timestamp: Date.now(),
      }),
      'service:status': async () => this.getStatus(),
      'service:getConfig': async () => this.callDaemon('daemon:getConfig', {}, () => loadConfig()),
      'service:saveConfig': async ({ patch }) =>
        this.callDaemon('daemon:saveConfig', { patch }, () => saveConfig(patch)),
      'service:setAssist': async ({ allowAssist }) => {
        this.controlledState.allowAssist = Boolean(allowAssist)
        return { ok: true, allowAssist: this.controlledState.allowAssist }
      },
      'service:deviceList': async () => this.fetchSignalingDevices(),
      'service:heartbeat': async ({ role, codeId, allowAssist }) => {
        const now = Date.now()
        if (role === 'controller') {
          this.controllerState = { online: true, lastHeartbeat: now }
        } else if (role === 'controlled') {
          this.controlledState = {
            online: true,
            lastHeartbeat: now,
            codeId: codeId || this.controlledState.codeId,
            allowAssist:
              typeof allowAssist === 'boolean' ? allowAssist : this.controlledState.allowAssist,
          }
        }
        return { ok: true, serverTime: now }
      },
    }

    this.controllerServer = new UdsRpcServer(controllerSock, commonHandlers)
    this.controlledServer = new UdsRpcServer(controlledSock, commonHandlers)
  }

  async callDaemon(method, params, fallbackFn) {
    try {
      return await callUdsRpc(this.daemonSocketPath, method, params, 2000)
    } catch {
      return fallbackFn()
    }
  }

  async fetchSignalingDevices() {
    try {
      const res = await fetch(`${this.signalBaseUrl}/api/v1/device/list`, {
        signal: AbortSignal.timeout(2500),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (err) {
      return { ok: false, devices: [], error: err?.message || 'signaling_unreachable' }
    }
  }

  async getStatus() {
    let daemon = { ok: false }
    try {
      daemon = await callUdsRpc(this.daemonSocketPath, 'daemon:ping', {}, 1200)
    } catch {
      daemon = { ok: false, error: 'daemon_unreachable' }
    }
    let signalingHealth = { ok: false }
    try {
      const res = await fetch(`${this.signalBaseUrl}/health`, {
        signal: AbortSignal.timeout(1500),
      })
      signalingHealth = await res.json()
    } catch {
      signalingHealth = { ok: false }
    }
    return {
      ok: true,
      role: 'EasyRemoteService',
      pid: process.pid,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      daemon,
      signalingHealth,
      controller: this.controllerState,
      controlled: this.controlledState,
      hostSubprocessPid: this.hostProcess?.pid || null,
      streamerPolicy: evaluateStreamerPolicy({ role: 'controlled' }),
    }
  }

  spawnHostServer() {
    if (this.hostProcess && !this.hostProcess.killed) return
    const script = path.join(__dirname, 'hostServer.mjs')
    const proc = spawn(process.execPath, [script], {
      env: process.env,
      stdio: 'inherit',
    })
    this.hostProcess = proc
    proc.on('exit', () => {
      this.hostProcess = null
      if (!this.hostStopping) {
        setTimeout(() => this.spawnHostServer(), 3000)
      }
    })
  }

  async start({ spawnHost = false } = {}) {
    const r1 = await this.controllerServer.start({ skipIfAlive: true })
    const r2 = await this.controlledServer.start({ skipIfAlive: true })
    if (spawnHost && r2.started) {
      this.spawnHostServer()
    }
    return { controller: r1, controlled: r2 }
  }

  stop() {
    this.hostStopping = true
    if (this.hostProcess) {
      this.hostProcess.kill()
      this.hostProcess = null
    }
    this.controllerServer.stop()
    this.controlledServer.stop()
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const spawnHost = process.argv.includes('--spawn-host')
  const svc = new EasyRemoteService()
  svc.start({ spawnHost }).then((res) => {
    console.log('[EasyRemoteService] ready:', JSON.stringify(res))
  })
  const shutdown = () => {
    svc.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
