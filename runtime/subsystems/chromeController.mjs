import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { WebSocket } from 'ws'

const KEY_CODE_MAP = {
  Backspace: { keyCode: 8, code: 'Backspace' },
  Tab: { keyCode: 9, code: 'Tab' },
  Enter: { keyCode: 13, code: 'Enter' },
  Escape: { keyCode: 27, code: 'Escape' },
  ' ': { keyCode: 32, code: 'Space' },
  PageUp: { keyCode: 33, code: 'PageUp' },
  PageDown: { keyCode: 34, code: 'PageDown' },
  End: { keyCode: 35, code: 'End' },
  Home: { keyCode: 36, code: 'Home' },
  ArrowLeft: { keyCode: 37, code: 'ArrowLeft' },
  ArrowUp: { keyCode: 38, code: 'ArrowUp' },
  ArrowRight: { keyCode: 39, code: 'ArrowRight' },
  ArrowDown: { keyCode: 40, code: 'ArrowDown' },
  Delete: { keyCode: 46, code: 'Delete' },
}

export function normalizeChromeUrl(rawUrl) {
  const s = String(rawUrl || '').trim()
  if (!s) return 'about:blank'
  if (/^(https?:\/\/|about:|chrome:\/\/|file:\/\/|data:)/i.test(s)) return s
  if (/^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s)) {
    return `http://${s}`
  }
  if (!/\s/.test(s) && s.includes('.')) {
    return `https://${s}`
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(s)}`
}

function clampInt(val, lo, hi, fallback) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(lo, Math.min(hi, Math.round(n)))
}

/**
 * Held-ACK sliding window for CDP Page.screencastFrame backpressure:
 * holds Chromium screencast ACKs until the remote renderer confirms receipt/paint,
 * replaces stale pending frames while ACKing superseded ones immediately,
 * and dynamically sizes window (1..3) based on EWMA ACK RTT.
 */
export class FrameWindow {
  constructor({ sendAck, onDispatch, minWindow = 1, maxWindow = 3, staleMs = 3500 } = {}) {
    this.sendAck = sendAck || (() => {})
    this.onDispatch = onDispatch || (() => {})
    this.minWindow = minWindow
    this.maxWindow = maxWindow
    this.staleMs = staleMs
    this.windowSize = 2
    this.inFlight = new Map()
    this.pendingFrame = null
    this.seq = 0
    this.droppedFrames = 0
    this.ewmaRttMs = 0
    this.lastAckRttMs = 0
  }

  pruneStale(now = Date.now()) {
    for (const [frameSeq, entry] of this.inFlight.entries()) {
      if (now - entry.sentAt >= this.staleMs) {
        this.inFlight.delete(frameSeq)
        this.sendAck(entry.sessionId)
      }
    }
    this.flushPending(now)
  }

  flushPending(now = Date.now()) {
    while (this.pendingFrame && this.inFlight.size < this.windowSize) {
      const next = this.pendingFrame
      this.pendingFrame = null
      const frameSeq = ++this.seq
      this.inFlight.set(frameSeq, {
        sessionId: next.sessionId,
        sentAt: now,
        targetId: next.targetId,
      })
      this.onDispatch({
        targetId: next.targetId,
        data: next.data,
        width: next.width,
        height: next.height,
        ts: now,
        frameSeq,
        droppedFrames: this.droppedFrames,
        windowSize: this.windowSize,
        inFlight: this.inFlight.size,
        ackRttMs: Math.round(this.ewmaRttMs),
      })
    }
  }

  onScreencastFrame({ targetId, sessionId, data, width, height }) {
    const now = Date.now()
    this.pruneStale(now)
    if (this.inFlight.size < this.windowSize) {
      const frameSeq = ++this.seq
      this.inFlight.set(frameSeq, { sessionId, sentAt: now, targetId })
      this.onDispatch({
        targetId,
        data,
        width,
        height,
        ts: now,
        frameSeq,
        droppedFrames: this.droppedFrames,
        windowSize: this.windowSize,
        inFlight: this.inFlight.size,
        ackRttMs: Math.round(this.ewmaRttMs),
      })
      return
    }
    if (this.pendingFrame) {
      // Unblock Chromium capture pipeline for superseded queued frame without sending stale pixels
      this.sendAck(this.pendingFrame.sessionId)
      this.droppedFrames += 1
    }
    this.pendingFrame = { targetId, sessionId, data, width, height, capturedAt: now }
  }

  ack(frameSeq) {
    const now = Date.now()
    const entry = this.inFlight.get(Number(frameSeq))
    if (entry) {
      this.inFlight.delete(Number(frameSeq))
      const sampleRtt = Math.max(1, now - entry.sentAt)
      this.lastAckRttMs = sampleRtt
      this.ewmaRttMs = this.ewmaRttMs ? this.ewmaRttMs * 0.7 + sampleRtt * 0.3 : sampleRtt
      const targetWin = this.ewmaRttMs <= 45 ? 3 : this.ewmaRttMs <= 120 ? 2 : 1
      this.windowSize = Math.max(this.minWindow, Math.min(this.maxWindow, targetWin))
      this.sendAck(entry.sessionId)
    }
    this.pruneStale(now)
    return {
      ok: true,
      ackRttMs: Math.round(this.ewmaRttMs),
      lastRttMs: Math.round(this.lastAckRttMs),
      windowSize: this.windowSize,
      inFlight: this.inFlight.size,
      droppedFrames: this.droppedFrames,
    }
  }

  reset() {
    if (this.pendingFrame) {
      this.sendAck(this.pendingFrame.sessionId)
      this.pendingFrame = null
    }
    for (const entry of this.inFlight.values()) {
      this.sendAck(entry.sessionId)
    }
    this.inFlight.clear()
    this.windowSize = 2
    this.droppedFrames = 0
    this.ewmaRttMs = 0
    this.lastAckRttMs = 0
  }
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => srv.close(() => resolve(true)))
    srv.listen(port, '127.0.0.1')
  })
}

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Direct loopback HTTP JSON request via node:http so system proxies (e.g. 127.0.0.1:3208 / 10808)
 * or HTTP_PROXY env vars never intercept local Chrome DevTools management calls.
 */
function requestLocalJson(port, pathname, method = 'GET', timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: Number(port),
        path: pathname,
        method,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`CDP HTTP ${res.statusCode} (${pathname})`))
            return
          }
          try {
            resolve(JSON.parse(text))
          } catch {
            resolve(text)
          }
        })
      }
    )
    req.on('timeout', () => {
      req.destroy(new Error(`CDP HTTP timeout (${pathname})`))
    })
    req.on('error', reject)
    req.end()
  })
}

/**
 * Manages a dedicated Chromium/Google Chrome instance over CDP:
 * headless by default (never hijacking remote desktop mouse/keyboard),
 * single-flight start() + SingletonLock self-healing, direct loopback CDP HTTP,
 * streams live JPEG frames via Page.startScreencast, injects DOM mouse/wheel/keyboard/IME events,
 * and exposes local TCP CDP endpoint for PortForwarding / DevTools / Playwright.
 */
export class ChromeController {
  constructor({ onFrame, onState, onStopped } = {}) {
    this.onFrame = onFrame || (() => {})
    this.onState = onState || (() => {})
    this.onStopped = onStopped || (() => {})

    this.chromePath = null
    this.chromeChecked = false
    this.proc = null
    this.running = false
    this.port = 9229
    this.headless = true
    this.profileDir = path.join(os.homedir(), '.easyremote', 'chrome-profile')
    this.browserVersion = ''
    this.wsEndpoint = ''

    this.startPromise = null
    this.attachPromise = null
    this.attachingTargetId = null
    this.activeTargetId = null
    this.mainFrameId = null
    this.cdpWs = null
    this.cdpSeq = 1
    this.cdpPending = new Map()
    this.viewport = { width: 1280, height: 800, quality: 72 }
    this.lastFrameAt = 0
    this.fallbackTimer = null
    this.frameWindow = null
    this.frameStaleTimer = null
    this.attachEpoch = 0
  }

  detectBinary() {
    if (this.chromeChecked && this.chromePath && fs.existsSync(this.chromePath)) {
      return this.chromePath
    }
    this.chromeChecked = true
    let candidates = []
    if (process.platform === 'darwin') {
      candidates = [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ]
    } else if (process.platform === 'win32') {
      const pf = process.env.PROGRAMFILES || 'C:\\Program Files'
      const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
      const localApp = process.env.LOCALAPPDATA || ''
      candidates = [
        path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
        localApp ? path.join(localApp, 'Google\\Chrome\\Application\\chrome.exe') : '',
        path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      ].filter(Boolean)
    } else {
      candidates = [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
      ]
    }
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        this.chromePath = p
        return p
      }
    }
    this.chromePath = null
    return null
  }

  async findFreePort(preferred = 9229) {
    const base = clampInt(preferred, 1024, 65000, 9229)
    for (let p = base; p < base + 30; p++) {
      if (await isPortAvailable(p)) return p
    }
    return base
  }

  async fetchJson(pathname, method = 'GET') {
    return requestLocalJson(this.port, pathname, method, 4000)
  }

  unlinkSingletonArtifacts(profileDir) {
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      const target = path.join(profileDir, name)
      try {
        fs.lstatSync(target)
        fs.unlinkSync(target)
      } catch {
        // missing or unremovable
      }
    }
  }

  async cleanupProfileLocks(profileDir) {
    const lockPath = path.join(profileDir, 'SingletonLock')
    let stat = null
    try {
      stat = fs.lstatSync(lockPath)
    } catch {
      this.unlinkSingletonArtifacts(profileDir)
      return
    }

    let pid = 0
    if (stat.isSymbolicLink()) {
      try {
        const target = fs.readlinkSync(lockPath)
        const m = String(target).match(/-(\d+)$/)
        if (m) pid = Number(m[1])
      } catch {
        pid = 0
      }
    }

    if (pid && pid !== this.proc?.pid && isPidAlive(pid)) {
      let matchesProfile = false
      if (process.platform !== 'win32') {
        try {
          const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
            encoding: 'utf8',
            timeout: 1500,
          })
          if (cmd && cmd.includes(profileDir)) {
            matchesProfile = true
          }
        } catch {
          // ignore ps failure
        }
      }

      if (matchesProfile) {
        try {
          process.kill(pid, 'SIGTERM')
        } catch {
          // ignore
        }
        const deadline = Date.now() + 1500
        while (Date.now() < deadline && isPidAlive(pid)) {
          await new Promise((r) => setTimeout(r, 80))
        }
        if (isPidAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            // ignore
          }
          await new Promise((r) => setTimeout(r, 120))
        }
        this.unlinkSingletonArtifacts(profileDir)
        return
      }
    }

    if (!pid || !isPidAlive(pid)) {
      this.unlinkSingletonArtifacts(profileDir)
    }
  }

  async isCdpAlive() {
    if (!this.running || !this.port) return false
    try {
      const info = await this.fetchJson('/json/version')
      if (info && info.webSocketDebuggerUrl) {
        this.browserVersion = info.Browser || this.browserVersion
        this.wsEndpoint = info.webSocketDebuggerUrl
        return true
      }
    } catch {
      // not alive
    }
    return false
  }

  async checkEnv() {
    const bin = this.detectBinary()
    const alive = await this.isCdpAlive()
    if (!alive && this.running && !this.proc) {
      this.running = false
    }
    return {
      ok: true,
      hasChrome: Boolean(bin),
      chromePath: bin,
      running: alive,
      port: this.port,
      headless: this.headless,
      profileDir: this.profileDir,
      browserVersion: this.browserVersion,
      activeTargetId: this.activeTargetId,
    }
  }

  async listTabs() {
    if (!(await this.isCdpAlive())) return []
    const items = await this.fetchJson('/json/list')
    if (!Array.isArray(items)) return []
    return items
      .filter((t) => t.type === 'page')
      .map((t) => ({
        id: t.id,
        title: t.title || '新标签页',
        url: t.url || 'about:blank',
        faviconUrl: t.faviconUrl || '',
        webSocketDebuggerUrl: t.webSocketDebuggerUrl || '',
      }))
  }

  async start(opts = {}) {
    if (this.startPromise) {
      if (!opts?.restart) {
        return this.startPromise
      }
      await this.startPromise.catch(() => {})
    }

    const runStart = async () => {
      const bin = this.detectBinary()
      if (!bin) {
        return { ok: false, error: 'chrome_binary_not_found' }
      }

      const wantHeadless = opts?.headless !== undefined ? Boolean(opts.headless) : this.headless
      const forceRestart = Boolean(opts?.restart)
      if (opts?.profileDir) {
        this.profileDir = String(opts.profileDir)
      }

      if (await this.isCdpAlive()) {
        if (!forceRestart && wantHeadless === this.headless) {
          const tabs = await this.listTabs()
          return {
            ok: true,
            running: true,
            port: this.port,
            headless: this.headless,
            profileDir: this.profileDir,
            browserVersion: this.browserVersion,
            wsEndpoint: this.wsEndpoint,
            tabs,
          }
        }
        await this.stop()
        await new Promise((r) => setTimeout(r, 350))
      }

      this.headless = wantHeadless
      fs.mkdirSync(this.profileDir, { recursive: true })
      await this.cleanupProfileLocks(this.profileDir)

      const port = await this.findFreePort(opts?.port || 9229)
      this.port = port

      const initialUrl = opts?.initialUrl ? normalizeChromeUrl(opts.initialUrl) : 'https://www.baidu.com'
      const args = [
        `--remote-debugging-port=${port}`,
        '--remote-debugging-address=127.0.0.1',
        '--remote-allow-origins=*',
        `--user-data-dir=${this.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,800',
      ]
      if (this.headless) {
        args.push('--headless=new')
      }
      args.push(initialUrl)

      const proc = spawn(bin, args, {
        detached: false,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      this.proc = proc
      this.running = true

      let stderrTail = ''
      proc.stderr?.on('data', (d) => {
        stderrTail = (stderrTail + d.toString('utf8')).slice(-1024)
      })

      proc.on('exit', (code) => {
        if (this.proc === proc) {
          this.proc = null
          this.running = false
          this.detachTab()
          this.onStopped({ reason: 'exited', code: code ?? 0 })
        }
      })

      const deadline = Date.now() + 10000
      let versionInfo = null
      while (Date.now() < deadline) {
        if (!this.proc || !this.running) {
          return {
            ok: false,
            error: `Chrome 启动提前退出: ${stderrTail.trim() || 'unknown_error'}`,
          }
        }
        try {
          versionInfo = await this.fetchJson('/json/version')
          if (versionInfo?.webSocketDebuggerUrl) break
        } catch {
          // wait for CDP port
        }
        await new Promise((r) => setTimeout(r, 150))
      }

      if (!versionInfo?.webSocketDebuggerUrl) {
        await this.stop()
        return { ok: false, error: 'Chrome CDP 调试端口就绪超时' }
      }

      this.browserVersion = versionInfo.Browser || ''
      this.wsEndpoint = versionInfo.webSocketDebuggerUrl
      let tabs = await this.listTabs()
      if (tabs.length === 0) {
        await this.openTab(initialUrl)
        tabs = await this.listTabs()
      }

      return {
        ok: true,
        running: true,
        port: this.port,
        headless: this.headless,
        profileDir: this.profileDir,
        browserVersion: this.browserVersion,
        wsEndpoint: this.wsEndpoint,
        tabs,
      }
    }

    this.startPromise = runStart().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async stop() {
    this.detachTab()
    const proc = this.proc
    this.proc = null
    this.running = false
    this.browserVersion = ''
    this.wsEndpoint = ''

    if (proc && proc.exitCode === null) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          resolve()
        }
        proc.once('exit', finish)
        try {
          proc.kill('SIGTERM')
        } catch {
          finish()
        }
        setTimeout(() => {
          if (!done) {
            try {
              proc.kill('SIGKILL')
            } catch {
              // ignore
            }
            finish()
          }
        }, 2500)
      })
    }

    await this.cleanupProfileLocks(this.profileDir)
    this.onStopped({ reason: 'stopped' })
    return { ok: true, running: false }
  }

  async openTab(rawUrl = 'https://www.baidu.com') {
    if (!(await this.isCdpAlive())) {
      const started = await this.start({ initialUrl: rawUrl })
      if (!started.ok) return started
      return { ok: true, tab: started.tabs?.[0] || null, tabs: started.tabs || [] }
    }
    const targetUrl = normalizeChromeUrl(rawUrl)
    let tab = null
    try {
      tab = await this.fetchJson(`/json/new?${encodeURIComponent(targetUrl)}`, 'PUT')
    } catch {
      tab = await this.fetchJson(`/json/new?${encodeURIComponent(targetUrl)}`, 'GET')
    }
    const tabs = await this.listTabs()
    return { ok: true, tab, tabs }
  }

  async closeTab(targetId) {
    if (!targetId) return { ok: false, error: 'missing_target_id' }
    if (this.activeTargetId === targetId) {
      this.detachTab()
    }
    try {
      await this.fetchJson(`/json/close/${targetId}`, 'GET')
    } catch {
      // ignore close errors
    }
    await new Promise((r) => setTimeout(r, 100))
    const tabs = await this.listTabs()
    return { ok: true, tabs }
  }

  detachTab() {
    this.attachEpoch += 1
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer)
      this.fallbackTimer = null
    }
    if (this.frameStaleTimer) {
      clearInterval(this.frameStaleTimer)
      this.frameStaleTimer = null
    }
    if (this.frameWindow) {
      this.frameWindow.reset()
      this.frameWindow = null
    }
    const ws = this.cdpWs
    this.cdpWs = null
    this.activeTargetId = null
    this.mainFrameId = null
    for (const pending of this.cdpPending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('cdp_detached'))
    }
    this.cdpPending.clear()
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id: this.cdpSeq++, method: 'Page.stopScreencast', params: {} }))
        }
        ws.close()
      } catch {
        // ignore
      }
    }
    return { ok: true }
  }

  cdpSend(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN) {
        reject(new Error('cdp_not_connected'))
        return
      }
      const id = this.cdpSeq++
      const timer = setTimeout(() => {
        this.cdpPending.delete(id)
        reject(new Error(`CDP ${method} timeout`))
      }, 8000)
      this.cdpPending.set(id, { resolve, reject, timer })
      this.cdpWs.send(JSON.stringify({ id, method, params }))
    })
  }

  async emitNavState(targetId, extra = {}) {
    if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN || this.activeTargetId !== targetId) {
      return null
    }
    try {
      const [hist, titleRes] = await Promise.all([
        this.cdpSend('Page.getNavigationHistory').catch(() => null),
        this.cdpSend('Runtime.evaluate', {
          expression: 'document.title',
          returnByValue: true,
        }).catch(() => null),
      ])
      const entries = hist?.entries || []
      const idx = typeof hist?.currentIndex === 'number' ? hist.currentIndex : 0
      const cur = entries[idx]
      const state = {
        targetId,
        url: cur?.url || '',
        title: titleRes?.result?.value || cur?.title || '新标签页',
        canGoBack: idx > 0,
        canGoForward: idx >= 0 && idx < entries.length - 1,
        loadError: null,
        ...extra,
      }
      this.onState(state)
      return state
    } catch {
      return null
    }
  }

  scheduleFallbackScreenshot(targetId, delayMs = 300) {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer)
    const sinceAt = Date.now()
    const epoch = this.attachEpoch
    this.fallbackTimer = setTimeout(async () => {
      if (epoch !== this.attachEpoch || this.activeTargetId !== targetId || this.lastFrameAt >= sinceAt) {
        return
      }
      try {
        const res = await this.cdpSend('Page.captureScreenshot', {
          format: 'jpeg',
          quality: this.viewport.quality,
        })
        if (epoch === this.attachEpoch && res?.data && this.activeTargetId === targetId) {
          this.lastFrameAt = Date.now()
          this.onFrame({
            targetId,
            data: res.data,
            width: this.viewport.width,
            height: this.viewport.height,
            ts: this.lastFrameAt,
          })
        }
      } catch {
        // ignore screenshot fallback failure
      }
    }, delayMs)
  }

  async attachTab(targetId, opts = {}) {
    if (this.attachPromise) {
      if (!targetId || targetId === this.attachingTargetId) {
        return this.attachPromise
      }
      await this.attachPromise.catch(() => {})
    }
    this.attachingTargetId = targetId || null
    const p = this._attachTabInner(targetId, opts).finally(() => {
      if (this.attachPromise === p) {
        this.attachPromise = null
        this.attachingTargetId = null
      }
    })
    this.attachPromise = p
    return p
  }

  async _attachTabInner(targetId, opts = {}) {
    const tabs = await this.listTabs()
    const tab = tabs.find((t) => t.id === targetId) || tabs[0]
    if (!tab || !tab.webSocketDebuggerUrl) {
      return { ok: false, error: 'tab_not_found' }
    }

    const width = clampInt(opts?.width, 480, 2560, this.viewport.width)
    const height = clampInt(opts?.height, 320, 1600, this.viewport.height)
    const quality = clampInt(opts?.quality, 30, 95, this.viewport.quality)
    this.viewport = { width, height, quality }

    if (this.activeTargetId === tab.id && this.cdpWs && this.cdpWs.readyState === WebSocket.OPEN) {
      await this.resizeViewport(tab.id, width, height)
      const state = await this.emitNavState(tab.id)
      this.scheduleFallbackScreenshot(tab.id, 120)
      return { ok: true, targetId: tab.id, width, height, ...(state || { url: tab.url, title: tab.title }) }
    }

    this.detachTab()
    const myEpoch = this.attachEpoch

    try {
      await this.fetchJson(`/json/activate/${tab.id}`, 'GET')
    } catch {
      // ignore activate error
    }

    const ws = new WebSocket(tab.webSocketDebuggerUrl)
    this.cdpWs = ws
    this.activeTargetId = tab.id
    this.lastFrameAt = 0
    const sendCdpAck = (sessionId) => {
      if (this.attachEpoch === myEpoch && this.cdpWs === ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            id: this.cdpSeq++,
            method: 'Page.screencastFrameAck',
            params: { sessionId },
          })
        )
      }
    }
    this.frameWindow = new FrameWindow({
      sendAck: sendCdpAck,
      onDispatch: (frame) => {
        if (this.attachEpoch !== myEpoch || this.activeTargetId !== tab.id) return
        this.lastFrameAt = frame.ts
        this.onFrame(frame)
      },
    })
    this.frameStaleTimer = setInterval(() => {
      if (this.attachEpoch === myEpoch) {
        this.frameWindow?.pruneStale()
      }
    }, 1500)

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 5000)
      ws.once('open', () => {
        clearTimeout(timer)
        resolve()
      })
      ws.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    ws.on('message', (raw) => {
      if (this.attachEpoch !== myEpoch) return
      let msg
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (msg.id && this.cdpPending.has(msg.id)) {
        const pending = this.cdpPending.get(msg.id)
        clearTimeout(pending.timer)
        this.cdpPending.delete(msg.id)
        if (msg.error) pending.reject(new Error(msg.error.message || 'CDP error'))
        else pending.resolve(msg.result)
        return
      }

      if (msg.method === 'Page.screencastFrame' && msg.params) {
        const { sessionId, data, metadata } = msg.params
        if (this.frameWindow) {
          this.frameWindow.onScreencastFrame({
            targetId: tab.id,
            sessionId,
            data,
            width: metadata?.deviceWidth || this.viewport.width,
            height: metadata?.deviceHeight || this.viewport.height,
          })
        } else {
          if (this.cdpWs === ws && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                id: this.cdpSeq++,
                method: 'Page.screencastFrameAck',
                params: { sessionId },
              })
            )
          }
          this.lastFrameAt = Date.now()
          this.onFrame({
            targetId: tab.id,
            data,
            width: metadata?.deviceWidth || this.viewport.width,
            height: metadata?.deviceHeight || this.viewport.height,
            ts: this.lastFrameAt,
          })
        }
      } else if (
        (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId) ||
        msg.method === 'Page.navigatedWithinDocument' ||
        msg.method === 'Page.loadEventFired'
      ) {
        if (msg.method === 'Page.frameNavigated' && msg.params?.frame?.id) {
          this.mainFrameId = msg.params.frame.id
        }
        this.emitNavState(tab.id, { loadError: null })
        if (msg.method === 'Page.loadEventFired') {
          this.scheduleFallbackScreenshot(tab.id, 80)
        }
      } else if (
        msg.method === 'Network.loadingFailed' &&
        msg.params?.type === 'Document' &&
        (!this.mainFrameId || !msg.params?.frameId || msg.params.frameId === this.mainFrameId)
      ) {
        this.emitNavState(tab.id, {
          loadError: msg.params.errorText || 'net::ERR_FAILED',
        })
      }
    })

    ws.on('close', () => {
      if (this.frameStaleTimer) {
        clearInterval(this.frameStaleTimer)
        this.frameStaleTimer = null
      }
      if (this.frameWindow) {
        this.frameWindow.reset()
        this.frameWindow = null
      }
      if (this.cdpWs === ws) {
        this.cdpWs = null
        this.activeTargetId = null
        this.mainFrameId = null
      }
    })

    await this.cdpSend('Page.enable').catch(() => {})
    await this.cdpSend('Runtime.enable').catch(() => {})
    await this.cdpSend('Network.enable').catch(() => {})
    try {
      const tree = await this.cdpSend('Page.getFrameTree')
      if (tree?.frameTree?.frame?.id) {
        this.mainFrameId = tree.frameTree.frame.id
      }
    } catch {
      // ignore frameTree lookup failure
    }
    await this.cdpSend('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    }).catch(() => {})
    await this.cdpSend('Page.startScreencast', {
      format: 'jpeg',
      quality,
      maxWidth: width,
      maxHeight: height,
      everyNthFrame: 1,
    }).catch(() => {})

    const navState = await this.emitNavState(tab.id)
    this.scheduleFallbackScreenshot(tab.id, 300)

    return {
      ok: true,
      targetId: tab.id,
      width,
      height,
      url: navState?.url || tab.url,
      title: navState?.title || tab.title,
      canGoBack: Boolean(navState?.canGoBack),
      canGoForward: Boolean(navState?.canGoForward),
    }
  }

  ackFrame(targetId, ack = {}) {
    if (!this.frameWindow || (targetId && this.activeTargetId && targetId !== this.activeTargetId)) {
      return { ok: false, error: 'no_active_frame_window' }
    }
    return this.frameWindow.ack(ack?.frameSeq)
  }

  async resizeViewport(targetId, width, height) {
    const w = clampInt(width, 480, 2560, 1280)
    const h = clampInt(height, 320, 1600, 800)
    this.viewport.width = w
    this.viewport.height = h
    if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN) {
      if (targetId) return this.attachTab(targetId, { width: w, height: h })
      return { ok: false, error: 'cdp_not_connected' }
    }
    if (targetId && this.activeTargetId !== targetId) {
      return this.attachTab(targetId, { width: w, height: h })
    }
    await this.cdpSend('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    }).catch(() => {})
    await this.cdpSend('Page.startScreencast', {
      format: 'jpeg',
      quality: this.viewport.quality,
      maxWidth: w,
      maxHeight: h,
      everyNthFrame: 1,
    }).catch(() => {})
    this.scheduleFallbackScreenshot(this.activeTargetId, 200)
    return { ok: true, width: w, height: h }
  }

  async ensureAttached(targetId) {
    if (!this.cdpWs || this.cdpWs.readyState !== WebSocket.OPEN || (targetId && this.activeTargetId !== targetId)) {
      const res = await this.attachTab(targetId, this.viewport)
      if (!res.ok) throw new Error(res.error || 'attach_failed')
    }
    return this.activeTargetId
  }

  async navigate(targetId, rawUrl) {
    const tid = await this.ensureAttached(targetId)
    const url = normalizeChromeUrl(rawUrl)
    const nav = await this.cdpSend('Page.navigate', { url })
    if (nav?.errorText) {
      this.emitNavState(tid, { loadError: nav.errorText })
    }
    setTimeout(() => this.emitNavState(tid), 350)
    this.scheduleFallbackScreenshot(tid, 500)
    return { ok: !nav?.errorText, targetId: tid, url, error: nav?.errorText || undefined }
  }

  async navAction(targetId, action) {
    const tid = await this.ensureAttached(targetId)
    if (action === 'back' || action === 'forward') {
      const hist = await this.cdpSend('Page.getNavigationHistory')
      const idx = Number(hist?.currentIndex ?? 0)
      const targetIdx = action === 'back' ? idx - 1 : idx + 1
      const entry = hist?.entries?.[targetIdx]
      if (entry) {
        await this.cdpSend('Page.navigateToHistoryEntry', { entryId: entry.id })
        setTimeout(() => this.emitNavState(tid), 300)
        this.scheduleFallbackScreenshot(tid, 450)
      }
      return { ok: true, action }
    }
    if (action === 'reload') {
      await this.cdpSend('Page.reload', {})
      this.scheduleFallbackScreenshot(tid, 450)
      return { ok: true, action }
    }
    if (action === 'stop') {
      await this.cdpSend('Page.stopLoading', {})
      return { ok: true, action }
    }
    if (action === 'screenshot') {
      const res = await this.cdpSend('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
      })
      if (res?.data) {
        this.lastFrameAt = Date.now()
        this.onFrame({
          targetId: tid,
          data: res.data,
          width: this.viewport.width,
          height: this.viewport.height,
          ts: this.lastFrameAt,
        })
      }
      return { ok: true, action, data: res?.data || '' }
    }
    return { ok: false, error: `unknown_nav_action:${action}` }
  }

  async injectInput(targetId, ev = {}) {
    await this.ensureAttached(targetId)
    const t = ev.type
    if (t === 'mouseMove' || t === 'mousePressed' || t === 'mouseReleased') {
      await this.cdpSend('Input.dispatchMouseEvent', {
        type: t,
        x: Math.round(Number(ev.x || 0)),
        y: Math.round(Number(ev.y || 0)),
        button: ev.button || 'left',
        clickCount: Number(ev.clickCount ?? (t === 'mouseMove' ? 0 : 1)),
        buttons: Number(ev.buttons ?? (t === 'mousePressed' ? 1 : 0)),
        modifiers: Number(ev.modifiers || 0),
      })
      return { ok: true }
    }
    if (t === 'wheel') {
      await this.cdpSend('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(Number(ev.x || 0)),
        y: Math.round(Number(ev.y || 0)),
        deltaX: Number(ev.deltaX || 0),
        deltaY: Number(ev.deltaY || 0),
        modifiers: Number(ev.modifiers || 0),
      })
      return { ok: true }
    }
    if (t === 'insertText' || t === 'paste') {
      await this.cdpSend('Input.insertText', { text: String(ev.text || '') })
      return { ok: true }
    }
    if (t === 'keyDown' || t === 'keyUp') {
      const key = String(ev.key || '')
      const mapped = KEY_CODE_MAP[key]
      const isPrintable = key.length === 1 && !ev.modifiers
      const vk = mapped?.keyCode || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : Number(ev.keyCode || 0))
      const code = mapped?.code || String(ev.code || '')
      await this.cdpSend('Input.dispatchKeyEvent', {
        type: t === 'keyDown' ? (isPrintable ? 'keyDown' : 'rawKeyDown') : 'keyUp',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        text: t === 'keyDown' && isPrintable ? key : undefined,
        unmodifiedText: t === 'keyDown' && isPrintable ? key : undefined,
        modifiers: Number(ev.modifiers || 0),
      })
      if (t === 'keyDown' && key === 'Enter') {
        await this.cdpSend('Input.dispatchKeyEvent', {
          type: 'char',
          text: '\r',
          unmodifiedText: '\r',
          windowsVirtualKeyCode: 13,
        }).catch(() => {})
      }
      return { ok: true }
    }
    return { ok: false, error: `unknown_input_type:${t}` }
  }

  dispose() {
    this.stop().catch(() => {})
  }
}
