import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ensureDataDirectories,
  getAllDevicePreferences,
  getDataDirectoryInfo,
  getDevicePreferences,
  loadConfig,
  saveConfig,
  setDevicePreferences,
} from '../shared/configStore.mjs'
import { collectSystemMetrics } from './subsystems/systemMetrics.mjs'
import { UdsRpcServer, resolveSocketPath } from './udsRpc.mjs'

export const DAEMON_SOCKET_PATH =
  process.env.EASYREMOTE_DAEMON_SOCK || resolveSocketPath('easyremote-daemon')

/**
 * Mirrors UURemoteDaemon (`com.uuremote.daemon`):
 * owns DirectoryGuardian on ~/.easyremote/, encrypted config & device preferences persistence,
 * launchd plist status inspection, and daemon-level diagnostics.
 */
export class EasyRemoteDaemon {
  constructor({ socketPath = DAEMON_SOCKET_PATH } = {}) {
    this.socketPath = socketPath
    this.startedAt = Date.now()
    this.guardianTimer = null
    this.server = new UdsRpcServer(socketPath, {
      'daemon:ping': async () => ({
        ok: true,
        pid: process.pid,
        uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
        socketPath: this.socketPath,
      }),
      'daemon:diagnostics': async () => this.getDiagnostics(),
      'daemon:getConfig': async () => loadConfig(),
      'daemon:saveConfig': async ({ patch }) => saveConfig(patch || {}),
      'daemon:getDevicePrefs': async ({ deviceKey }) =>
        deviceKey ? getDevicePreferences(deviceKey) : getAllDevicePreferences(),
      'daemon:setDevicePrefs': async ({ deviceKey, prefs }) =>
        setDevicePreferences(deviceKey, prefs || {}),
      'daemon:launchdStatus': async () => this.getLaunchdStatus(),
    })
  }

  getLaunchdStatus() {
    if (process.platform !== 'darwin') {
      return { supported: false, items: [] }
    }
    const candidates = [
      { label: 'com.easyremote.daemon', path: '/Library/LaunchDaemons/com.easyremote.daemon.plist' },
      { label: 'com.easyremote.agent', path: '/Library/LaunchAgents/com.easyremote.agent.plist' },
      {
        label: 'com.easyremote.ui',
        path: path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.easyremote.ui.plist'),
      },
    ]
    return {
      supported: true,
      items: candidates.map((c) => ({ ...c, installed: fs.existsSync(c.path) })),
    }
  }

  async getDiagnostics() {
    ensureDataDirectories()
    const metrics = await collectSystemMetrics()
    return {
      ok: true,
      role: 'EasyRemoteDaemon',
      pid: process.pid,
      socketPath: this.socketPath,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      dataDir: getDataDirectoryInfo(),
      launchd: this.getLaunchdStatus(),
      metrics,
    }
  }

  async start() {
    ensureDataDirectories()
    const res = await this.server.start({ skipIfAlive: true })
    if (res.started) {
      this.guardianTimer = setInterval(() => {
        ensureDataDirectories()
      }, 600_000)
      this.guardianTimer.unref?.()
    }
    return res
  }

  stop() {
    if (this.guardianTimer) {
      clearInterval(this.guardianTimer)
      this.guardianTimer = null
    }
    this.server.stop()
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const daemon = new EasyRemoteDaemon()
  daemon.start().then((info) => {
    console.log('[EasyRemoteDaemon] ready:', JSON.stringify(info))
  })
  const shutdown = () => {
    daemon.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
