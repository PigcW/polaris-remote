import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { RustPtyClient } from './rustPtyClient.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PTY_BRIDGE_PATH = path.join(__dirname, 'pty_bridge.py')
const MAX_SCROLLBACK = 65536

function clampCols(cols) {
  const n = Number(cols)
  if (!Number.isFinite(n)) return 100
  return Math.max(10, Math.min(500, Math.round(n)))
}

function clampRows(rows) {
  const n = Number(rows)
  if (!Number.isFinite(n)) return 30
  return Math.max(4, Math.min(200, Math.round(n)))
}

/**
 * Mirrors UURemote TmuxController + TerminalManager+Mux:
 * spawns real POSIX PTY sessions (via pty_bridge.py on macOS/Linux) with optional tmux persistence,
 * supports resize (TIOCSWINSZ + SIGWINCH), scrollback replay, detach (keep-alive), attach, rename, and kill.
 */
export class TmuxController {
  constructor({ onOutput, onExit, disableRustPty = false, rustSocketPath } = {}) {
    this.onOutput = onOutput || (() => {})
    this.onExit = onExit || (() => {})
    this.tmuxPath = null
    this.tmuxChecked = false
    this.pythonPath = null
    this.pythonChecked = false
    this.sessions = new Map()
    this.rustSessionIds = new Set()
    this.disableRustPty = Boolean(disableRustPty)
    this.rustClient = new RustPtyClient({
      onOutput: (termId, text) => this.onOutput(termId, text),
      onExit: (termId, code) => {
        this.rustSessionIds.delete(termId)
        this.onExit(termId, code)
      },
      socketPath: rustSocketPath,
      disabled: this.disableRustPty,
    })
  }

  resolveTmuxBinary() {
    if (this.tmuxChecked) return this.tmuxPath
    this.tmuxChecked = true
    const candidates = [
      '/opt/homebrew/bin/tmux',
      '/usr/local/bin/tmux',
      '/usr/bin/tmux',
    ]
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        this.tmuxPath = p
        return p
      }
    }
    return null
  }

  resolvePythonBinary() {
    if (this.pythonChecked) return this.pythonPath
    this.pythonChecked = true
    if (process.platform === 'win32' || !fs.existsSync(PTY_BRIDGE_PATH)) {
      return null
    }
    const candidates = [
      '/usr/bin/python3',
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
    ]
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        this.pythonPath = p
        return p
      }
    }
    return null
  }

  resolveDefaultShell() {
    if (process.platform === 'win32') return 'powershell.exe'
    if (process.env.SHELL && fs.existsSync(process.env.SHELL)) return process.env.SHELL
    if (fs.existsSync('/bin/zsh')) return '/bin/zsh'
    if (fs.existsSync('/bin/bash')) return '/bin/bash'
    return '/bin/sh'
  }

  resolveCwd(cwd) {
    const resolved =
      !cwd || cwd === '~'
        ? os.homedir()
        : cwd.startsWith('~/')
          ? path.join(os.homedir(), cwd.slice(2))
          : cwd
    return fs.existsSync(resolved) ? resolved : os.homedir()
  }

  async checkEnv() {
    const bin = this.resolveTmuxBinary()
    const py = this.resolvePythonBinary()
    const rust = await this.rustClient.checkBinary()
    const shell = this.resolveDefaultShell()
    let tmuxVersion = ''
    if (bin) {
      try {
        const { stdout } = await execFileAsync(bin, ['-V'], { timeout: 1500 })
        tmuxVersion = stdout.trim()
      } catch {
        // ignore version failure
      }
    }
    const hasPythonPty = Boolean(py && process.platform !== 'win32')
    return {
      ok: true,
      hasTmux: Boolean(bin),
      tmuxPath: bin,
      tmuxVersion,
      hasPty: Boolean(rust.available || hasPythonPty),
      hasRustPty: rust.available,
      rustPtyVersion: rust.version,
      ptyBackend: rust.available ? 'rust-daemon' : hasPythonPty ? 'pty-bridge' : 'pipe',
      defaultShell: shell,
      activeManagedCount: this.sessions.size + this.rustSessionIds.size,
    }
  }

  async listSessions() {
    const env = await this.checkEnv()
    const list = []
    const seenIds = new Set()
    const managedTmuxNames = new Set()

    if (env.hasRustPty && (this.rustSessionIds.size > 0 || this.rustClient.hasSocketFile())) {
      try {
        const res = await this.rustClient.request({ cmd: 'list' })
        if (res?.ok && Array.isArray(res.sessions)) {
          this.rustSessionIds.clear()
          for (const s of res.sessions) {
            if (!s?.id) continue
            this.rustSessionIds.add(s.id)
            seenIds.add(s.id)
            list.push({
              id: s.id,
              name: s.name || s.id,
              isTmux: false,
              isPty: true,
              backend: 'rust-daemon',
              windows: s.windows || 1,
              attached: Boolean(s.attached),
              cols: s.cols || 100,
              rows: s.rows || 30,
              cwd: s.cwd || '~',
              shell: s.shell || env.defaultShell,
              createdAt: s.createdAt || 0,
              lastActivityAt: s.lastActivityAt || 0,
            })
          }
        }
      } catch {
        // Daemon might not be running or stale; ignore and continue listing local/tmux sessions
      }
    }

    for (const [id, info] of this.sessions.entries()) {
      if (info.exited || seenIds.has(id)) continue
      seenIds.add(id)
      if (info.tmuxSessionName) {
        managedTmuxNames.add(info.tmuxSessionName)
      }
      list.push({
        id,
        name: info.name,
        isTmux: info.isTmux,
        isPty: info.isPty,
        windows: 1,
        attached: Boolean(info.attached),
        cols: info.cols,
        rows: info.rows,
        cwd: info.cwd,
        shell: info.shell,
        createdAt: info.createdAt,
        lastActivityAt: info.lastActivityAt,
      })
    }

    if (env.hasTmux && env.tmuxPath) {
      try {
        const { stdout } = await execFileAsync(
          env.tmuxPath,
          ['list-sessions', '-F', '#{session_name}|#{session_windows}|#{session_attached}'],
          { timeout: 1500 }
        )
        for (const line of stdout.split('\n')) {
          const clean = line.trim()
          if (!clean) continue
          const [name, windows, attached] = clean.split('|')
          if (!name || managedTmuxNames.has(name) || this.sessions.has(`tmux:${name}`)) continue
          list.push({
            id: `tmux:${name}`,
            name,
            isTmux: true,
            isPty: true,
            windows: Number(windows || 1),
            attached: attached === '1',
            cols: 100,
            rows: 30,
            cwd: '~',
            shell: env.defaultShell,
            createdAt: 0,
            lastActivityAt: 0,
          })
        }
      } catch {
        // no tmux server running yet
      }
    }

    return {
      ok: true,
      hasTmux: env.hasTmux,
      hasPty: env.hasPty,
      hasRustPty: env.hasRustPty,
      rustPtyVersion: env.rustPtyVersion,
      ptyBackend: env.ptyBackend,
      tmuxVersion: env.tmuxVersion,
      sessions: list,
    }
  }

  async openSession(termId, cwd = '~', sessionName = '', opts = {}) {
    const id = String(termId || `term_${Date.now()}`)
    const cols = clampCols(opts?.cols)
    const rows = clampRows(opts?.rows)
    const attachExisting = opts?.attachExisting !== false

    const existing = this.sessions.get(id)
    if (attachExisting && existing && !existing.exited) {
      return this.attachSession(id, { cols, rows, replay: true })
    }

    const tmuxBin = this.resolveTmuxBinary()
    const pyBin = this.resolvePythonBinary()
    const shell = this.resolveDefaultShell()
    const finalCwd = this.resolveCwd(cwd)

    const rawName = sessionName || (id.startsWith('tmux:') ? id.slice(5) : id)
    const safeName = String(rawName).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48) || id

    // Prefer Rust persistent PTY daemon for non-tmux sessions unless explicitly forced to tmux
    const wantRustPty = !this.disableRustPty && !id.startsWith('tmux:') && opts?.useTmux !== true
    if (wantRustPty) {
      const rust = await this.rustClient.checkBinary()
      if (rust.available) {
        try {
          if (attachExisting && (this.rustSessionIds.has(id) || this.rustClient.hasSocketFile())) {
            const attached = await this.rustClient.request({
              cmd: 'attach',
              id,
              cols,
              rows,
              replay: true,
            })
            if (attached?.ok) {
              this.rustSessionIds.add(id)
              return {
                ok: true,
                termId: id,
                name: attached.name || safeName,
                shell: attached.shell || shell,
                cwd: attached.cwd || finalCwd,
                cols: attached.cols || cols,
                rows: attached.rows || rows,
                hasTmux: Boolean(tmuxBin),
                isTmux: false,
                isPty: true,
                backend: 'rust-daemon',
                attached: true,
                scrollback: attached.scrollback || '',
                vtSnapshot: attached.vtSnapshot || '',
              }
            }
          }

          const opened = await this.rustClient.request({
            cmd: 'open',
            id,
            name: safeName,
            cwd: finalCwd,
            cols,
            rows,
          })
          if (opened?.ok) {
            this.rustSessionIds.add(id)
            return {
              ok: true,
              termId: opened.termId || id,
              name: opened.name || safeName,
              shell: opened.shell || shell,
              cwd: opened.cwd || finalCwd,
              cols: opened.cols || cols,
              rows: opened.rows || rows,
              hasTmux: Boolean(tmuxBin),
              isTmux: false,
              isPty: true,
              backend: 'rust-daemon',
              attached: true,
              scrollback: opened.scrollback || '',
              vtSnapshot: opened.vtSnapshot || '',
            }
          }
        } catch (err) {
          console.warn('[TmuxController] Rust PTY open failed, falling back to bridge:', err?.message || err)
        }
      }
    }

    let targetCmd = shell
    let targetArgs = process.platform === 'win32' ? [] : shell.endsWith('zsh') || shell.endsWith('bash') ? ['-il'] : ['-i']
    let isTmux = false
    let tmuxSessionName = ''

    if (tmuxBin && (id.startsWith('tmux:') || opts?.useTmux !== false)) {
      tmuxSessionName = id.startsWith('tmux:') ? id.slice(5) : safeName
      targetCmd = tmuxBin
      targetArgs = ['new-session', '-A', '-s', tmuxSessionName]
      isTmux = true
    }

    const usePty = Boolean(pyBin && process.platform !== 'win32')
    const spawnEnv = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      EASYREMOTE_SESSION: safeName,
    }

    let proc
    if (usePty) {
      proc = spawn(pyBin, ['-u', PTY_BRIDGE_PATH, String(cols), String(rows), finalCwd, targetCmd, ...targetArgs], {
        cwd: finalCwd,
        env: spawnEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } else {
      const fallbackArgs = process.platform === 'win32' ? [] : ['-i']
      proc = spawn(shell, fallbackArgs, {
        cwd: finalCwd,
        env: spawnEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    }

    const now = Date.now()
    const record = {
      id,
      proc,
      name: safeName,
      isTmux,
      isPty: usePty,
      tmuxSessionName,
      shell,
      cwd: finalCwd,
      cols,
      rows,
      attached: true,
      createdAt: now,
      lastActivityAt: now,
      scrollback: '',
      exited: false,
      exitCode: null,
    }
    this.sessions.set(id, record)

    const appendScrollback = (text) => {
      if (!text) return
      record.lastActivityAt = Date.now()
      record.scrollback += text
      if (record.scrollback.length > MAX_SCROLLBACK) {
        record.scrollback = record.scrollback.slice(record.scrollback.length - MAX_SCROLLBACK)
      }
      this.onOutput(id, text)
    }

    const finishExit = (code) => {
      if (record.exited) return
      record.exited = true
      record.exitCode = code ?? 0
      this.sessions.delete(id)
      this.onExit(id, record.exitCode)
    }

    if (usePty) {
      let stdoutBuf = ''
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8')
        let nlIdx = stdoutBuf.indexOf('\n')
        while (nlIdx !== -1) {
          const line = stdoutBuf.slice(0, nlIdx).trim()
          stdoutBuf = stdoutBuf.slice(nlIdx + 1)
          if (line) {
            try {
              const msg = JSON.parse(line)
              if (msg.t === 'o' && typeof msg.d === 'string') {
                const text = Buffer.from(msg.d, 'base64').toString('utf8')
                appendScrollback(text)
              } else if (msg.t === 'e') {
                finishExit(msg.code)
              }
            } catch {
              // ignore malformed line
            }
          }
          nlIdx = stdoutBuf.indexOf('\n')
        }
      })
      proc.stderr.on('data', (d) => {
        const errText = d.toString('utf8')
        if (errText.trim()) appendScrollback(errText)
      })
      proc.on('exit', (code) => {
        finishExit(code)
      })
    } else {
      proc.stdout.on('data', (d) => appendScrollback(d.toString('utf8')))
      proc.stderr.on('data', (d) => appendScrollback(d.toString('utf8')))
      proc.on('exit', (code) => {
        appendScrollback(`\r\n[会话已退出 code=${code ?? 0}]\r\n`)
        finishExit(code)
      })
    }

    return {
      ok: true,
      termId: id,
      name: safeName,
      shell,
      cwd: finalCwd,
      cols,
      rows,
      hasTmux: Boolean(tmuxBin),
      isTmux,
      isPty: usePty,
      attached: true,
      scrollback: '',
    }
  }

  async attachSession(termId, opts = {}) {
    const id = String(termId || '')
    const item = this.sessions.get(id)
    if (item && !item.exited) {
      item.attached = true
      if (opts?.cols && opts?.rows) {
        this.resizeSession(id, opts.cols, opts.rows)
      }
      return {
        ok: true,
        termId: id,
        name: item.name,
        shell: item.shell,
        cwd: item.cwd,
        cols: item.cols,
        rows: item.rows,
        isTmux: item.isTmux,
        isPty: item.isPty,
        attached: true,
        scrollback: opts?.replay === false ? '' : item.scrollback,
      }
    }

    if (!this.disableRustPty && id && !id.startsWith('tmux:')) {
      const rust = await this.rustClient.checkBinary()
      if (rust.available && (this.rustSessionIds.has(id) || this.rustClient.hasSocketFile())) {
        try {
          const attached = await this.rustClient.request({
            cmd: 'attach',
            id,
            cols: opts?.cols ? clampCols(opts.cols) : undefined,
            rows: opts?.rows ? clampRows(opts.rows) : undefined,
            replay: opts?.replay !== false,
          })
          if (attached?.ok) {
            this.rustSessionIds.add(id)
            return {
              ok: true,
              termId: id,
              name: attached.name || id,
              shell: attached.shell || this.resolveDefaultShell(),
              cwd: attached.cwd || '~',
              cols: attached.cols || clampCols(opts?.cols),
              rows: attached.rows || clampRows(opts?.rows),
              isTmux: false,
              isPty: true,
              backend: 'rust-daemon',
              attached: true,
              scrollback: attached.scrollback || '',
              vtSnapshot: attached.vtSnapshot || '',
            }
          }
        } catch {
          // Fall through to tmux / not found
        }
      }
    }

    if (id.startsWith('tmux:')) {
      return this.openSession(id, '~', id.slice(5), { ...opts, attachExisting: false })
    }
    return { ok: false, error: 'terminal_not_found' }
  }

  async resizeSession(termId, cols, rows) {
    const id = String(termId || '')
    const nextCols = clampCols(cols)
    const nextRows = clampRows(rows)
    if (this.rustSessionIds.has(id)) {
      try {
        const res = await this.rustClient.request({
          cmd: 'resize',
          id,
          cols: nextCols,
          rows: nextRows,
        })
        if (res?.ok) return { ok: true, termId: id, cols: nextCols, rows: nextRows }
      } catch (err) {
        return { ok: false, error: err?.message || 'rust_pty_resize_failed' }
      }
    }
    const item = this.sessions.get(id)
    if (!item || item.exited) return { ok: false, error: 'terminal_not_found' }
    item.cols = nextCols
    item.rows = nextRows
    if (item.isPty && item.proc?.stdin?.writable) {
      item.proc.stdin.write(`${JSON.stringify({ t: 'r', cols: nextCols, rows: nextRows })}\n`)
    }
    return { ok: true, termId: id, cols: nextCols, rows: nextRows }
  }

  async renameSession(termId, newName) {
    const cleanName = String(newName || '').trim().slice(0, 48)
    if (!cleanName) return { ok: false, error: 'invalid_name' }
    if (this.rustSessionIds.has(termId)) {
      try {
        const res = await this.rustClient.request({ cmd: 'rename', id: termId, name: cleanName })
        if (res?.ok) return { ok: true, termId, name: res.name || cleanName }
      } catch (err) {
        return { ok: false, error: err?.message || 'rust_pty_rename_failed' }
      }
    }
    const item = this.sessions.get(termId)
    if (item) {
      const oldTmux = item.tmuxSessionName
      item.name = cleanName
      if (item.isTmux && oldTmux && this.resolveTmuxBinary()) {
        const nextTmux = cleanName.replace(/[^a-zA-Z0-9_.-]/g, '_')
        try {
          await execFileAsync(this.tmuxPath, ['rename-session', '-t', oldTmux, nextTmux], { timeout: 1500 })
          item.tmuxSessionName = nextTmux
        } catch {
          // ignore tmux rename error
        }
      }
      return { ok: true, termId, name: item.name }
    }
    if (String(termId).startsWith('tmux:') && this.resolveTmuxBinary()) {
      const oldName = String(termId).slice(5)
      const nextTmux = cleanName.replace(/[^a-zA-Z0-9_.-]/g, '_')
      try {
        await execFileAsync(this.tmuxPath, ['rename-session', '-t', oldName, nextTmux], { timeout: 1500 })
        return { ok: true, termId: `tmux:${nextTmux}`, name: nextTmux }
      } catch (err) {
        return { ok: false, error: err?.message || 'tmux_rename_failed' }
      }
    }
    return { ok: false, error: 'terminal_not_found' }
  }

  async writeSession(termId, data) {
    const id = String(termId || '')
    const payload = String(data ?? '')
    if (this.rustSessionIds.has(id)) {
      try {
        const encoded = Buffer.from(payload, 'utf8').toString('base64')
        const res = await this.rustClient.request({ cmd: 'write', id, d: encoded }, 4000)
        return res?.ok ? { ok: true } : { ok: false, error: res?.error || 'rust_pty_write_failed' }
      } catch (err) {
        return { ok: false, error: err?.message || 'rust_pty_write_failed' }
      }
    }
    const item = this.sessions.get(id)
    if (!item || item.exited || !item.proc?.stdin?.writable) {
      return { ok: false, error: 'terminal_not_found' }
    }
    item.lastActivityAt = Date.now()
    if (item.isPty) {
      const encoded = Buffer.from(payload, 'utf8').toString('base64')
      item.proc.stdin.write(`${JSON.stringify({ t: 'i', d: encoded })}\n`)
    } else {
      item.proc.stdin.write(payload)
    }
    return { ok: true }
  }

  async detachSession(termId) {
    const id = String(termId || '')
    if (this.rustSessionIds.has(id)) {
      try {
        const res = await this.rustClient.request({ cmd: 'detach', id })
        if (res?.ok) return { ok: true, termId: id, attached: false }
      } catch (err) {
        return { ok: false, error: err?.message || 'rust_pty_detach_failed' }
      }
    }
    const item = this.sessions.get(id)
    if (!item) return { ok: false, error: 'terminal_not_found' }
    item.attached = false
    return { ok: true, termId: id, attached: false }
  }

  async killSession(termId) {
    const id = String(termId || '')
    if (this.rustSessionIds.has(id)) {
      this.rustSessionIds.delete(id)
      try {
        await this.rustClient.request({ cmd: 'kill', id })
      } catch {
        // session may have already exited
      }
      return { ok: true, termId: id }
    }
    const item = this.sessions.get(id)
    const tmuxTarget = item?.tmuxSessionName || (id.startsWith('tmux:') ? id.slice(5) : '')

    if (item) {
      item.exited = true
      this.sessions.delete(id)
      try {
        if (item.isPty && item.proc?.stdin?.writable) {
          item.proc.stdin.write(`${JSON.stringify({ t: 'k', sig: 15 })}\n`)
        }
        item.proc?.kill('SIGTERM')
      } catch {
        // ignore kill error
      }
    }

    if (tmuxTarget && this.resolveTmuxBinary()) {
      try {
        await execFileAsync(this.tmuxPath, ['kill-session', '-t', tmuxTarget], { timeout: 1500 })
      } catch {
        // tmux session may already be gone
      }
    }

    return { ok: true, termId: id }
  }

  closeSession(termId, opts = {}) {
    if (opts?.detachOnly) {
      return this.detachSession(termId)
    }
    return this.killSession(termId)
  }

  dispose() {
    this.rustClient.disconnect()
    for (const id of Array.from(this.sessions.keys())) {
      const item = this.sessions.get(id)
      if (!item) continue
      item.exited = true
      this.sessions.delete(id)
      try {
        if (item.isPty && item.proc?.stdin?.writable) {
          item.proc.stdin.write(`${JSON.stringify({ t: 'k', sig: 15 })}\n`)
        }
        item.proc?.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }
}
