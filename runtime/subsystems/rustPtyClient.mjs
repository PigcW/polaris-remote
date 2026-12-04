import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

const DEFAULT_BINARY_NAME =
  process.platform === 'win32' ? 'easyremote-terminal-host.exe' : 'easyremote-terminal-host'
const DEFAULT_BINARY_PATH = path.resolve(__dirname, '../../native/bin', DEFAULT_BINARY_NAME)
const DEFAULT_SOCKET_PATH = path.join(os.homedir(), '.easyremote', 'terminal-host.sock')

/**
 * Persistent socket client for the Rust `easyremote-terminal-host` PTY daemon.
 * Automatically spawns the detached daemon when needed and reuses surviving sessions.
 */
export class RustPtyClient {
  constructor({
    onOutput,
    onExit,
    binaryPath = DEFAULT_BINARY_PATH,
    socketPath = DEFAULT_SOCKET_PATH,
    disabled = false,
  } = {}) {
    this.onOutput = onOutput || (() => {})
    this.onExit = onExit || (() => {})
    this.binaryPath = binaryPath
    this.socketPath = socketPath
    this.disabled = Boolean(disabled)

    this.binaryChecked = false
    this.available = false
    this.version = ''

    this.socket = null
    this.connectPromise = null
    this.lineBuffer = ''
    this.reqSeq = 0
    this.pending = new Map()
  }

  /**
   * Checks once whether the compiled Rust PTY binary is present and runnable.
   */
  async checkBinary() {
    if (this.disabled) {
      this.binaryChecked = true
      this.available = false
      this.version = ''
      return { available: false, version: '' }
    }
    if (this.binaryChecked) {
      return { available: this.available, version: this.version }
    }
    this.binaryChecked = true
    if (!fs.existsSync(this.binaryPath)) {
      this.available = false
      return { available: false, version: '' }
    }
    try {
      const { stdout } = await execFileAsync(this.binaryPath, ['--version'], { timeout: 2000 })
      this.version = String(stdout || '').trim()
      this.available = Boolean(this.version)
    } catch {
      this.available = false
      this.version = ''
    }
    return { available: this.available, version: this.version }
  }

  hasSocketFile() {
    if (this.disabled) return false
    try {
      return fs.existsSync(this.socketPath)
    } catch {
      return false
    }
  }

  async ensureConnected() {
    const bin = await this.checkBinary()
    if (!bin.available) {
      throw new Error('rust_pty_binary_unavailable')
    }
    if (this.socket && !this.socket.destroyed && this.socket.writable) {
      return this.socket
    }
    if (this.connectPromise) {
      return this.connectPromise
    }
    this.connectPromise = this._connectOrSpawn().finally(() => {
      this.connectPromise = null
    })
    return this.connectPromise
  }

  async _connectOrSpawn() {
    try {
      return await this._connectOnce(500)
    } catch {
      // Stale or absent daemon: remove leftover socket and spawn a detached daemon.
    }

    const socketDir = path.dirname(this.socketPath)
    fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 })
    try {
      if (fs.existsSync(this.socketPath)) {
        fs.unlinkSync(this.socketPath)
      }
    } catch {
      // Ignore unlink race
    }

    const child = spawn(this.binaryPath, ['--daemon', '--socket', this.socketPath], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.unref()

    const deadline = Date.now() + 2500
    let lastError = null
    while (Date.now() < deadline) {
      try {
        return await this._connectOnce(300)
      } catch (err) {
        lastError = err
        await new Promise((r) => setTimeout(r, 40))
      }
    }
    throw lastError || new Error('rust_pty_daemon_start_timeout')
  }

  _connectOnce(timeoutMs) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.socketPath)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        sock.destroy()
        reject(new Error('rust_pty_connect_timeout'))
      }, timeoutMs)

      sock.once('connect', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this._attachSocket(sock)
        resolve(sock)
      })

      sock.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        reject(err)
      })
    })
  }

  _attachSocket(sock) {
    this.socket = sock
    this.lineBuffer = ''

    sock.on('data', (chunk) => {
      this.lineBuffer += chunk.toString('utf8')
      let idx = this.lineBuffer.indexOf('\n')
      while (idx !== -1) {
        const rawLine = this.lineBuffer.slice(0, idx).trim()
        this.lineBuffer = this.lineBuffer.slice(idx + 1)
        idx = this.lineBuffer.indexOf('\n')
        if (!rawLine) continue
        this._handleLine(rawLine)
      }
    })

    const teardown = () => {
      if (this.socket === sock) {
        this.socket = null
      }
      for (const [reqId, entry] of this.pending.entries()) {
        clearTimeout(entry.timer)
        entry.reject(new Error('rust_pty_socket_closed'))
        this.pending.delete(reqId)
      }
    }

    sock.on('close', teardown)
    sock.on('error', teardown)
  }

  _handleLine(rawLine) {
    let msg = null
    try {
      msg = JSON.parse(rawLine)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return

    if (msg.reqId && this.pending.has(msg.reqId)) {
      const entry = this.pending.get(msg.reqId)
      this.pending.delete(msg.reqId)
      clearTimeout(entry.timer)
      entry.resolve(msg)
      return
    }

    if (msg.t === 'o' && msg.id) {
      const text = Buffer.from(msg.d || '', 'base64').toString('utf8')
      if (text) this.onOutput(msg.id, text)
      return
    }

    if (msg.t === 'e' && msg.id) {
      const code = typeof msg.code === 'number' ? msg.code : 0
      this.onExit(msg.id, code)
    }
  }

  async request(payload, timeoutMs = 5000) {
    const sock = await this.ensureConnected()
    const reqId = `r${++this.reqSeq}`
    const packet = JSON.stringify({ ...payload, reqId }) + '\n'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new Error(`rust_pty_rpc_timeout:${payload.cmd || 'unknown'}`))
      }, timeoutMs)

      this.pending.set(reqId, { resolve, reject, timer })
      sock.write(packet, (err) => {
        if (!err) return
        if (this.pending.has(reqId)) {
          const entry = this.pending.get(reqId)
          this.pending.delete(reqId)
          clearTimeout(entry.timer)
          reject(err)
        }
      })
    })
  }

  /**
   * Closes the local client socket without terminating persistent PTY sessions in the daemon.
   */
  disconnect() {
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {
        // ignore
      }
      this.socket = null
    }
    for (const [reqId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new Error('rust_pty_client_disconnected'))
      this.pending.delete(reqId)
    }
  }
}
