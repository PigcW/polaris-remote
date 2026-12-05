import { DeviceOS, DeviceSpecs, MonitorInfo, PeerCapabilities } from '../types/remote'
import { DEFAULT_LOCAL_HTTP_URL } from '../../shared/endpoints.mjs'

export interface RemotePeerSummary {
  clientId: string
  codeId: string
  name: string
  os: DeviceOS
  runtime: 'electron' | 'web'
  accountId?: string
  allowSameAccountControl?: boolean
  controlledBy?: string
  controlledByClientId?: string
  macAddress?: string
  lastSeenAt?: number
  specs: Partial<DeviceSpecs>
  monitors: MonitorInfo[]
  allowAssist: boolean
  capabilities: Partial<PeerCapabilities>
  publicKeyHex?: string
  fingerprint?: string
  workspaceId?: string
  directEndpoints?: Array<{
    kind: string
    label?: string
    host: string
    port: number
    wsUrl: string
    dnsName?: string
    meshProvider?: string
  }>
  status: 'online' | 'controlled'
  ip: string
  connectedAt: number
}

export interface RegisterPayload {
  clientId: string
  codeId: string
  name: string
  os: DeviceOS
  runtime: 'electron' | 'web'
  ephemeral?: boolean
  accountId?: string
  accountToken?: string
  allowSameAccountControl?: boolean
  macAddress?: string
  specs: DeviceSpecs
  monitors: MonitorInfo[]
  allowAssist: boolean
  assistCode: string
  capabilities: PeerCapabilities
  abilityMap?: Record<string, any>
  publicKeyHex?: string
  fingerprint?: string
  workspaceId?: string
  directEndpoints?: Array<{
    kind: string
    label?: string
    host: string
    port: number
    wsUrl: string
    dnsName?: string
    meshProvider?: string
  }>
}

type SignalMessage = Record<string, any>
type Listener = (msg: SignalMessage) => void

export class SignalingClient {
  private ws: WebSocket | null = null
  private url: string
  private registerPayload: RegisterPayload | null = null
  private listeners = new Set<Listener>()
  private statusListeners = new Set<(connected: boolean, rttMs: number, lanIps: string[]) => void>()
  private pendingRpc = new Map<
    string,
    { resolve: (data: any) => void; reject: (err: Error) => void; timer: number }
  >()
  private reconnectTimer: number | null = null
  private pingTimer: number | null = null
  private pongTimeoutTimer: number | null = null
  private lastPongAt = 0
  private reconnectAttempts = 0
  private onlineHandler: (() => void) | null = null
  private disposed = false
  private authToken = ''
  private accountToken = ''
  private lowPowerMode = false
  public connected = false
  public rttMs = 0
  public lanIps: string[] = []

  private static readonly PING_INTERVAL_MS = 5000
  private static readonly LOW_POWER_PING_INTERVAL_MS = 20000
  private static readonly PONG_TIMEOUT_MS = 12000
  private static readonly LOW_POWER_PONG_TIMEOUT_MS = 45000
  private static readonly BACKOFF_STEPS_MS = [500, 1000, 2000, 4000, 8000, 15000]

  constructor(url: string, authToken = '', accountToken = '') {
    this.url = url
    this.authToken = authToken
    this.accountToken = accountToken
  }

  getUrl(): string {
    return this.url
  }

  getAuthToken(): string {
    return this.authToken
  }

  getAccountToken(): string {
    return this.accountToken
  }

  getHttpBaseUrl(): string {
    try {
      const u = new URL(this.url)
      u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:'
      u.pathname = ''
      u.search = ''
      return u.toString().replace(/\/$/, '')
    } catch {
      return DEFAULT_LOCAL_HTTP_URL
    }
  }

  setUrl(url: string, authToken?: string, accountToken?: string, autoConnect = true) {
    const nextTok = authToken !== undefined ? authToken : this.authToken
    const nextAccTok = accountToken !== undefined ? accountToken : this.accountToken
    const unchanged = this.url === url && this.authToken === nextTok && this.accountToken === nextAccTok
    if (unchanged && (!autoConnect || this.connected || (this.ws && this.ws.readyState === WebSocket.CONNECTING))) {
      return
    }
    this.url = url
    this.authToken = nextTok
    this.accountToken = nextAccTok
    this.disconnect()
    if (autoConnect) {
      this.disposed = false
      this.connect()
    }
  }

  setRegisterPayload(payload: RegisterPayload) {
    this.registerPayload = payload
    if (this.connected) {
      this.send({ type: 'register', ...payload })
    }
  }

  onMessage(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  onStatusChange(fn: (connected: boolean, rttMs: number, lanIps: string[]) => void): () => void {
    this.statusListeners.add(fn)
    return () => this.statusListeners.delete(fn)
  }

  private emitStatus() {
    for (const fn of this.statusListeners) {
      fn(this.connected, this.rttMs, this.lanIps)
    }
  }

  private ensureOnlineListener() {
    if (this.onlineHandler || typeof window === 'undefined' || !window.addEventListener) return
    this.onlineHandler = () => {
      if (this.disposed) return
      this.reconnectAttempts = 0
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
      this.connect()
    }
    window.addEventListener('online', this.onlineHandler)
  }

  private removeOnlineListener() {
    if (this.onlineHandler && typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('online', this.onlineHandler)
      this.onlineHandler = null
    }
  }

  private scheduleReconnect() {
    if (this.disposed || this.reconnectTimer !== null) return
    const steps = SignalingClient.BACKOFF_STEPS_MS
    const base = steps[Math.min(this.reconnectAttempts, steps.length - 1)]
    this.reconnectAttempts += 1
    const jittered = Math.round(base * (0.8 + Math.random() * 0.4))
    const delayMs = Math.max(250, Math.min(15000, jittered))
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delayMs)
  }

  connect() {
    if (this.disposed) return
    this.ensureOnlineListener()
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    try {
      let targetUrl = this.url
      if (this.authToken || this.accountToken) {
        try {
          const parsed = new URL(this.url)
          if (this.authToken) parsed.searchParams.set('token', this.authToken)
          if (this.accountToken) parsed.searchParams.set('accountToken', this.accountToken)
          targetUrl = parsed.toString()
        } catch {
          // keep original url
        }
      }
      const ws = new WebSocket(targetUrl)
      this.ws = ws

      ws.onopen = () => {
        if (this.ws !== ws) return
        this.connected = true
        this.reconnectAttempts = 0
        this.lastPongAt = Date.now()
        if (this.registerPayload) {
          this.send({ type: 'register', ...this.registerPayload })
        }
        this.emitStatus()
        this.startPing()
      }

      ws.onmessage = (ev) => {
        let msg: SignalMessage
        try {
          msg = JSON.parse(String(ev.data))
        } catch {
          return
        }

        if (msg.type === 'welcome') {
          this.lanIps = Array.isArray(msg.lanIps) ? msg.lanIps : []
          this.emitStatus()
          return
        }

        if (msg.type === 'pong' && typeof msg.ts === 'number') {
          this.lastPongAt = Date.now()
          this.rttMs = Math.max(1, this.lastPongAt - msg.ts)
          this.resetPongWatchdog()
          this.emitStatus()
          return
        }

        if (msg.type === 'channel:rpc_response' && msg.requestId) {
          const pending = this.pendingRpc.get(msg.requestId)
          if (pending) {
            window.clearTimeout(pending.timer)
            this.pendingRpc.delete(msg.requestId)
            if (msg.ok) pending.resolve(msg.data)
            else pending.reject(new Error(msg.error || 'RPC failed'))
          }
          return
        }

        for (const fn of this.listeners) {
          fn(msg)
        }
      }

      ws.onclose = () => {
        if (this.ws && this.ws !== ws) return
        this.ws = null
        this.connected = false
        this.stopPing()
        this.emitStatus()
        this.scheduleReconnect()
      }

      ws.onerror = () => {
        // close event will handle reconnect
      }
    } catch {
      this.connected = false
      this.emitStatus()
      this.scheduleReconnect()
    }
  }

  private getPingIntervalMs(): number {
    return this.lowPowerMode
      ? SignalingClient.LOW_POWER_PING_INTERVAL_MS
      : SignalingClient.PING_INTERVAL_MS
  }

  private getPongTimeoutMs(): number {
    return this.lowPowerMode
      ? SignalingClient.LOW_POWER_PONG_TIMEOUT_MS
      : SignalingClient.PONG_TIMEOUT_MS
  }

  setLowPowerMode(enabled: boolean) {
    const next = Boolean(enabled)
    if (this.lowPowerMode === next) return
    this.lowPowerMode = next
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.startPing()
    }
  }

  private resetPongWatchdog() {
    if (this.pongTimeoutTimer !== null) {
      window.clearTimeout(this.pongTimeoutTimer)
      this.pongTimeoutTimer = null
    }
    const timeoutMs = this.getPongTimeoutMs()
    this.pongTimeoutTimer = window.setTimeout(() => {
      this.pongTimeoutTimer = null
      if (this.disposed) return
      const staleMs = Date.now() - this.lastPongAt
      if (staleMs >= this.getPongTimeoutMs()) {
        const staleWs = this.ws
        this.ws = null
        this.connected = false
        this.stopPing()
        this.emitStatus()
        try {
          staleWs?.close(4000, 'pong_timeout')
        } catch {
          // ignore close error on zombie socket
        }
        this.scheduleReconnect()
      }
    }, timeoutMs)
  }

  private startPing() {
    this.stopPing()
    this.lastPongAt = Date.now()
    this.resetPongWatchdog()
    this.send({ type: 'ping', ts: Date.now() })
    this.pingTimer = window.setInterval(() => {
      if (Date.now() - this.lastPongAt > this.getPongTimeoutMs()) {
        const staleWs = this.ws
        this.ws = null
        this.connected = false
        this.stopPing()
        this.emitStatus()
        try {
          staleWs?.close(4000, 'pong_timeout')
        } catch {
          // ignore close error
        }
        this.scheduleReconnect()
        return
      }
      this.send({ type: 'ping', ts: Date.now() })
    }, this.getPingIntervalMs())
  }

  private stopPing() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.pongTimeoutTimer !== null) {
      window.clearTimeout(this.pongTimeoutTimer)
      this.pongTimeoutTimer = null
    }
  }

  send(msg: SignalMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
      return true
    }
    return false
  }

  requestRpc<T = any>(toClientId: string, action: string, payload: Record<string, any> = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.connected) {
        reject(new Error('信令服务器未连接'))
        return
      }
      const requestId = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const timer = window.setTimeout(() => {
        this.pendingRpc.delete(requestId)
        reject(new Error(`RPC ${action} 超时`))
      }, 15000)
      this.pendingRpc.set(requestId, { resolve, reject, timer })
      this.send({
        type: 'channel:rpc',
        toClientId,
        requestId,
        action,
        payload,
      })
    })
  }

  disconnect() {
    this.disposed = true
    this.removeOnlineListener()
    this.stopPing()
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const cur = this.ws
      this.ws = null
      cur.close()
    }
    this.connected = false
  }

  dispose() {
    this.disconnect()
  }
}
