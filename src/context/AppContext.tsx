import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  AppSettings,
  ConnectStage,
  ControlledSessionBannerState,
  Device,
  DeviceOS,
  FavoriteAssistDevice,
  FileNode,
  IncomingSessionRequest,
  LiveStreamStats,
  NavTab,
  PasteFileTransferState,
  PortMappingRule,
  RemoteCursorShape,
  RemoteSessionConfig,
  SecondScreenReceiverDevice,
  SecondScreenScaleMode,
  SecondScreenState,
  SettingCategory,
  ToastItem,
  TransferTask,
  VideoQuality,
} from '../types/remote'
import { ScannedPortService } from '../types/native'
import {
  DEFAULT_SETTINGS,
  INITIAL_DEVICES,
  INITIAL_FAVORITES,
  INITIAL_LOCAL_FILES,
  INITIAL_PORT_MAPPINGS,
  INITIAL_REMOTE_FILES,
} from '../data/mockData'
import { NativeDisplayMode, PrivacyPermissionsReport } from '../types/native'
import { MediaPacketPayload, NativeAudioPlayer } from '../services/nativeMediaDecoder'
import { NativeMediaTransportClient } from '../services/nativeMediaTransport'
import { RemotePeerSummary, SignalingClient } from '../services/signalingClient'
import { RelayFramePayload, STREAMER_CHANNELS, WebRTCSessionManager } from '../services/webrtcSession'
import {
  DEFAULT_LOCAL_HTTP_URL,
  DEFAULT_LOCAL_SIGNALING_URL,
  LEGACY_NODE_URL_SETS,
} from '../../shared/endpoints.mjs'
import { toRtcIceServers } from '../../shared/customRelayParser.mjs'
import { API_PATHS, RPC_ACTIONS } from '../../shared/protocol.mjs'
import {
  canTransitionTransferStatus,
  createRemoteSessionStateMachine,
  REMOTE_SESSION_STATES,
  TRANSFER_TERMINAL_STATES,
  type RemoteSessionState,
} from '../../shared/stateMachines.mjs'
import { wakeOnLanDevice as apiWakeOnLanDevice } from '../services/apiClient'
import { createHostRpcHandler, createLocalActionHandler } from './hostRpcHandler'
import { useAuthController } from './useAuthController'
import {
  computeVirtualDisplaySpec,
  useSecondScreenController,
} from './useSecondScreenController'
import { toElectronAccelerator } from '../utils/shortcutMatcher'

export interface StandaloneDesktopTarget {
  deviceId?: string
  clientId?: string
  name: string
  ip?: string
  os?: string
  isLocal?: boolean
  signalUrl?: string
  pipMode?: boolean
}

const STORAGE_KEY = 'easyremote_state_v446'
const CLIENT_ID_KEY = 'easyremote_client_id_v1'

function getOrCreateClientId() {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY)
    if (existing) return existing
    const created = `er_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    localStorage.setItem(CLIENT_ID_KEY, created)
    return created
  } catch {
    return `er_${Date.now().toString(36)}`
  }
}

function getOrCreateCodeId(clientId: string) {
  let hash = 0
  for (let i = 0; i < clientId.length; i++) {
    hash = (hash * 31 + clientId.charCodeAt(i)) % 900000000
  }
  const num = String(100000000 + Math.abs(hash)).slice(0, 9)
  return num.replace(/(\d{3})(?=\d)/g, '$1 ')
}

function generateAssistCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)]
  }
  return out
}

interface AppContextValue {
  clientId: string
  localCodeId: string
  isElectronRuntime: boolean
  accessibilityTrusted: boolean | null
  screenRecordingGranted: boolean | null
  refreshPrivacyPermissions: () => Promise<PrivacyPermissionsReport | null>
  signalingConnected: boolean
  signalingRttMs: number
  rttHistory: number[]
  lanIps: string[]
  liveMediaStream: MediaStream | null
  relayFrame: RelayFramePayload | null
  liveStats: LiveStreamStats | null
  connectionState: 'connecting' | 'connected' | 'disconnected' | 'failed'
  reconnectActiveSession: () => void
  remoteCursor: RemoteCursorShape | null
  toggleNativeMediaEngine: (
    enabled: boolean,
    codec?: 'h264' | 'hevc',
    opts?: { colorMode?: 'normal' | 'trueColor'; hdrEnabled?: boolean }
  ) => Promise<void>
  toggleControllerMic: (enabled: boolean) => Promise<void>
  kickRemoteDevice: (clientId: string) => Promise<void>
  remoteControlUntrusted: boolean
  dismissRemoteUntrusted: () => void
  remoteCaptureUntrusted: boolean
  dismissRemoteCaptureUntrusted: () => void
  remoteDisplayModes: NativeDisplayMode[]
  reconfigureRemoteStream: (opts: {
    width?: number
    height?: number
    fps?: number
    maxBitrateMbps?: number
    quality?: VideoQuality
    followHost?: boolean
    switchHostDisplay?: boolean
  }) => Promise<void>
  switchTransportMode: (highSpeedTransit: boolean) => void
  toggleHostPrivacyScreen: (
    mode: RemoteSessionConfig['privacyMode'],
    screensaverPreset?: string,
    customWallpaper?: string
  ) => void
  toggleHostMute: (muted: boolean) => void
  createRemoteVirtualDisplay: (opts?: { width?: number; height?: number; refreshRate?: number }) => Promise<{ ok: boolean; displayId?: number; error?: string }>
  removeRemoteVirtualDisplay: (displayId?: number) => Promise<{ ok: boolean }>
  sendTransferTaskControl: (action: 'update' | 'upsert', task: TransferTask) => void
  subscribeNativeMediaPackets: (cb: (pkt: MediaPacketPayload) => void) => () => void
  sendAnnotationStroke: (stroke: { color: string; width: number; points: Array<{ nx: number; ny: number }> }) => void
  clearAnnotations: () => void
  switchRemoteDisplay: (monitorIndex: number) => void
  getSignalingHttpUrl: () => string
  requestRemoteOpenAccessibility: () => Promise<void>
  requestRemoteOpenScreenRecording: () => Promise<void>
  incomingRequest: IncomingSessionRequest | null
  respondIncomingRequest: (accept: boolean) => Promise<void>
  activeControlledSession: ControlledSessionBannerState | null
  controlledSessions: ControlledSessionBannerState[]
  disconnectControlledSession: (sessionId?: string) => void
  disconnectAllControlledSessions: () => void
  connectStage: ConnectStage
  connectStartedAt: number | null
  markFirstFrameRendered: () => void
  pasteFileTransfer: PasteFileTransferState | null
  updatePasteFileTransfer: (next: PasteFileTransferState | null) => void
  dismissPasteFileTransfer: () => void
  loginAccount: (profile: {
    identifier?: string
    accountId?: string
    email?: string
    phone?: string
    registerType?: 'email' | 'phone'
    nickname?: string
    password?: string
    mode?: 'login' | 'register'
  }) => Promise<boolean>
  logoutAccount: () => void
  sendControlInput: (payload: Record<string, unknown>) => void
  requestRemoteRpc: <T = any>(
    toClientId: string,
    action: string,
    payload?: Record<string, any>
  ) => Promise<T>
  subscribeRemoteTermOutput: (cb: (payload: { termId: string; data: string }) => void) => () => void
  subscribeRemoteTermExit: (cb: (payload: { termId: string; code: number }) => void) => () => void
  chromeDeviceId: string | null
  openChrome: (deviceId: string) => void
  closeChrome: () => void
  subscribeRemoteChromeFrame: (
    cb: (payload: {
      targetId: string
      data: string
      width: number
      height: number
      ts: number
      frameSeq?: number
      droppedFrames?: number
      windowSize?: number
      inFlight?: number
      ackRttMs?: number
    }) => void
  ) => () => void
  subscribeRemoteChromeState: (
    cb: (payload: { targetId: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loadError?: string | null }) => void
  ) => () => void
  subscribeRemoteChromeStopped: (cb: (payload: { reason?: string; code?: number }) => void) => () => void
  cdpTunnels: Record<string, { ruleId: string; localPort: number; remotePort: number; targetClientId: string }>
  startCdpTunnel: (deviceId: string, localPort?: number, remotePort?: number) => Promise<{ ok: boolean; localPort?: number; error?: string }>
  stopCdpTunnel: (deviceId: string) => Promise<{ ok: boolean }>
  signalingUrl: string
  startLocalLoopbackStream: () => Promise<void>
  activeTab: NavTab
  setActiveTab: (tab: NavTab) => void
  devices: Device[]
  deviceSnapshots: Record<string, string>
  refreshDeviceSnapshot: (deviceId: string) => Promise<string | null>
  selectedDeviceId: string
  setSelectedDeviceId: (id: string) => void
  selectedDevice: Device | undefined
  favorites: FavoriteAssistDevice[]
  settings: AppSettings
  updateSettings: (patch: Partial<AppSettings>) => void
  portMappings: PortMappingRule[]
  secondScreen: SecondScreenState
  setSecondScreen: React.Dispatch<React.SetStateAction<SecondScreenState>>
  connectSecondScreen: (targetId: string) => void
  disconnectSecondScreen: () => void
  startWirelessSecondScreen: (opts?: {
    width?: number
    height?: number
    fps?: 60 | 120
    hiDPI?: boolean
    codec?: 'jpeg' | 'h264'
    resolutionMode?: 'auto' | 'manual'
    scaleMode?: SecondScreenScaleMode
  }) => Promise<void>
  stopWirelessSecondScreen: () => Promise<void>
  flipSecondScreenOrientation: () => Promise<void>
  setSecondScreenScaleMode: (mode: SecondScreenScaleMode) => Promise<void>
  activeSession: RemoteSessionConfig | null
  startSession: (
    device: Device,
    options?: { mode?: 'control' | 'view'; launchAppId?: string; launchAppName?: string; isPartnerAssist?: boolean }
  ) => void
  connectByAssistCode: (codeId: string, assistCode: string, remark?: string) => boolean
  updateSession: (patch: Partial<RemoteSessionConfig>) => void
  closeSession: () => void
  minimizeSession: () => void
  restoreSession: () => void
  renameDevice: (deviceId: string, newName: string) => void
  deleteDevice: (deviceId: string) => void
  wakeOnLanDevice: (deviceId: string) => void
  wakingDeviceIds: string[]
  takeoverDevice: (deviceId: string) => void
  restartOrShutdownDevice: (deviceId: string, action: 'restart' | 'shutdown') => void
  togglePinQuickApp: (deviceId: string, appId: string) => void
  addQuickApp: (deviceId: string, name: string, category: string) => void
  addFavorite: (fav: Omit<FavoriteAssistDevice, 'id' | 'online' | 'os' | 'lastConnected'>) => void
  updateFavorite: (id: string, patch: Partial<FavoriteAssistDevice>) => void
  deleteFavorite: (id: string) => void
  localAllowAssist: boolean
  setLocalAllowAssist: (allow: boolean) => void
  localAssistCode: string
  refreshLocalAssistCode: () => void
  fileTransferDeviceId: string | null
  openFileTransfer: (deviceId: string) => void
  closeFileTransfer: () => void
  localFiles: FileNode[]
  remoteFiles: FileNode[]
  setLocalFiles: React.Dispatch<React.SetStateAction<FileNode[]>>
  setRemoteFiles: React.Dispatch<React.SetStateAction<FileNode[]>>
  transferTasks: TransferTask[]
  enqueueTransfer: (
    fileName: string,
    direction: 'upload' | 'download',
    sizeBytes: number,
    targetPath: string,
    instantDone?: boolean,
    opts?: { id?: string; isFolder?: boolean; isRealTransfer?: boolean }
  ) => string
  updateTransferTask: (taskId: string, patch: Partial<TransferTask>) => void
  pauseTransfer: (taskId: string) => void
  resumeTransfer: (taskId: string) => void
  cancelTransfer: (taskId: string) => void
  getTransferStatus: (taskId: string) => TransferTask['status']
  clearCompletedTransfers: () => void
  openDesktopInNewWindow: (device: Device) => Promise<void>
  openPipWindow: (device: Device, opts?: { aspectRatio?: number }) => Promise<void>
  terminalDeviceId: string | null
  openTerminal: (deviceId: string) => void
  closeTerminal: () => void
  portMappingDeviceId: string | null
  openPortMapping: (deviceId: string) => void
  closePortMapping: () => void
  addPortMapping: (
    rule: Omit<PortMappingRule, 'id' | 'bytesTransferred'>
  ) => Promise<{ ok: boolean; ruleId?: string; localPort?: number; error?: string; code?: string }>
  togglePortMapping: (id: string) => Promise<void>
  deletePortMapping: (id: string) => void
  scanDevicePorts: (
    deviceId: string,
    opts?: { forceRefresh?: boolean }
  ) => Promise<{
    ok: boolean
    platform?: string
    scannedAt?: number
    cached?: boolean
    services: ScannedPortService[]
    error?: string
  }>
  settingsOpen: boolean
  settingsCategory: SettingCategory
  openSettings: (category?: SettingCategory) => void
  closeSettings: () => void
  serverStatus: 'connected' | 'reconnecting'
  reconnectServer: () => void
  discoverLanSignaling: (opts?: { autoSwitch?: boolean; silent?: boolean }) => Promise<any>
  stunProbeResults: Array<Record<string, any>>
  probeAndSelectBestStun: (silent?: boolean) => Promise<any>
  toasts: ToastItem[]
  pushToast: (type: ToastItem['type'], message: string) => void
  dismissToast: (id: string) => void
}

function classifyFileWriteError(err: unknown): string {
  const msg = String((err as any)?.message || err || '')
  if (/ENOSPC|no space|disk full/i.test(msg)) {
    return '目标磁盘空间不足，请清理磁盘空间后重试'
  }
  if (/EACCES|EPERM|permission denied/i.test(msg)) {
    return '目标目录无写入权限，请在隐私权限中检查完全磁盘访问'
  }
  return msg || '文件写入失败'
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  }
  return btoa(bin)
}

function getPhysicalCaptureSize(fallbackW = 3840, fallbackH = 2160): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: fallbackW, height: fallbackH }
  const dpr = Math.max(1, Number(window.devicePixelRatio || 1))
  const lw = Number(window.screen?.width || 1920)
  const lh = Number(window.screen?.height || 1080)
  const physW = Math.min(3840, Math.round(lw * dpr))
  const physH = Math.min(2400, Math.round(lh * dpr))
  return {
    width: physW > 0 ? physW : fallbackW,
    height: physH > 0 ? physH : fallbackH,
  }
}

function isRemoteCloudUrl(url: string) {
  const raw = String(url || '').trim()
  if (!raw) return false
  if (/^wss:\/\//i.test(raw)) return true
  try {
    const h = new URL(raw).hostname.toLowerCase()
    return Boolean(h && h !== 'localhost' && h !== '127.0.0.1' && h !== '::1')
  } catch {
    return false
  }
}

function getWebOriginDefaultSignalingUrl() {
  if (typeof window === 'undefined' || window.easyRemoteNative?.isElectron) return ''
  const host = String(window.location?.host || '').trim()
  const hostname = String(window.location?.hostname || '').trim().toLowerCase()
  const proto = String(window.location?.protocol || '').toLowerCase()
  if (!host || proto === 'file:' || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
    return ''
  }
  const wsProto = proto === 'https:' ? 'wss:' : 'ws:'
  return `${wsProto}//${host}/ws`
}

const AppContext = createContext<AppContextValue | null>(null)

function normalizeBackboneSettings(base: AppSettings): AppSettings {
  const defaultNodes = DEFAULT_SETTINGS.backboneNodes || []
  const defaultById = new Map(defaultNodes.map((node) => [node.id, node]))
  const legacyUrlSets: Record<string, Set<string>> = {
    'node-aliyun': new Set(LEGACY_NODE_URL_SETS['node-aliyun'] || []),
    'node-cf': new Set(LEGACY_NODE_URL_SETS['node-cf'] || []),
  }
  const sourceNodes = Array.isArray(base.backboneNodes) && base.backboneNodes.length > 0 ? base.backboneNodes : defaultNodes
  const migrated = sourceNodes
    .filter((n: any) => !(n?.id === 'node-cf' && legacyUrlSets['node-cf']?.has(n?.url)))
    .map((n: any) => {
      const def = defaultById.get(n?.id)
      const isLegacy =
        Boolean(def) &&
        (legacyUrlSets[n.id]?.has(n?.url) || String(n?.name || '').includes('示例'))
      if (isLegacy && def) {
        return { ...def, ...(n?.authToken ? { authToken: n.authToken } : {}) }
      }
      return n
    })
  const existingIds = new Set(migrated.map((n: any) => n?.id))
  for (const def of defaultNodes) {
    if (!existingIds.has(def.id)) migrated.push(def)
  }

  let signalingUrl = base.signalingUrl
  if (legacyUrlSets['node-aliyun'].has(signalingUrl) || legacyUrlSets['node-cf'].has(signalingUrl)) {
    signalingUrl = defaultById.get('node-aliyun')?.url || signalingUrl
  }

  return {
    ...base,
    backboneNodes: migrated,
    signalingUrl,
  }
}

export const AppProvider: React.FC<{
  children: React.ReactNode
  standaloneDesktop?: StandaloneDesktopTarget | null
}> = ({ children, standaloneDesktop = null }) => {
  const loadSaved = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }
  const saved = loadSaved()

  const clientId = useMemo(() => {
    if (standaloneDesktop) {
      return `er_deskwin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    }
    return getOrCreateClientId()
  }, [Boolean(standaloneDesktop)])
  const localCodeId = useMemo(() => getOrCreateCodeId(clientId), [clientId])
  const isElectronRuntime = Boolean(window.easyRemoteNative?.isElectron)

  const [activeTab, setActiveTab] = useState<NavTab>('all')
  const [staticDevices, setStaticDevices] = useState<Device[]>(() => {
    const raw: any[] = Array.isArray(saved?.devices) ? saved.devices : INITIAL_DEVICES
    const legacyDemoIds = new Set(['dev-win-4090', 'dev-linux-ws', 'dev-mac-render', 'dev-win-sleep'])
    const cleaned = raw.filter(
      (d) => d && d.category !== 'cloud' && !String(d.id || '').startsWith('cloud-') && !legacyDemoIds.has(d.id)
    )
    return cleaned.length > 0 ? cleaned : INITIAL_DEVICES
  })
  const [livePeers, setLivePeers] = useState<RemotePeerSummary[]>([])
  const [offlineBoundPeers, setOfflineBoundPeers] = useState<RemotePeerSummary[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    saved?.selectedDeviceId ?? INITIAL_DEVICES[0]?.id ?? 'dev-local-mbp'
  )
  const [favorites, setFavorites] = useState<FavoriteAssistDevice[]>(() => {
    const legacyFavIds = new Set(['fav-1', 'fav-2', 'fav-3'])
    const raw: FavoriteAssistDevice[] = Array.isArray(saved?.favorites) ? saved.favorites : INITIAL_FAVORITES
    return raw.filter((f) => f && !legacyFavIds.has(f.id))
  })
  const [settings, setSettings] = useState<AppSettings>(() => {
    const querySignal = standaloneDesktop?.signalUrl || new URLSearchParams(window.location.search).get('signal')
    let cachedTheme: 'light' | 'dark' = 'light'
    try {
      const t = localStorage.getItem('easyremote_theme_v1')
      if (t === 'dark' || t === 'light') cachedTheme = t
    } catch {
      // ignore
    }
    const base: AppSettings = normalizeBackboneSettings({
      ...DEFAULT_SETTINGS,
      theme: cachedTheme,
      ...(saved?.settings ?? {}),
      account: {
        ...DEFAULT_SETTINGS.account,
        ...(saved?.settings?.account ?? {}),
      },
    })
    if (base.theme !== 'light' && base.theme !== 'dark') {
      base.theme = cachedTheme
    }
    const webOriginSignal = getWebOriginDefaultSignalingUrl()
    if (querySignal) {
      base.signalingUrl = querySignal
    } else if (webOriginSignal && (!saved?.settings?.signalingUrl || base.signalingUrl === DEFAULT_SETTINGS.signalingUrl)) {
      base.signalingUrl = webOriginSignal
    }
    base.clientSecurityLockUnlocked = base.clientSecurityLockEnabled ? false : true
    return base
  })

  useEffect(() => {
    const theme = settings.theme === 'dark' ? 'dark' : 'light'
    document.documentElement.setAttribute('data-theme', theme)
    try {
      localStorage.setItem('easyremote_theme_v1', theme)
    } catch {
      // ignore
    }
  }, [settings.theme])
  const [portMappings, setPortMappings] = useState<PortMappingRule[]>(() => {
    const legacyPmIds = new Set(['pm-1', 'pm-2', 'pm-3'])
    const raw: PortMappingRule[] = Array.isArray(saved?.portMappings) ? saved.portMappings : INITIAL_PORT_MAPPINGS
    return raw.filter((r) => r && !legacyPmIds.has(r.id))
  })
  const [secondScreen, setSecondScreen] = useState<SecondScreenState>({
    connectedTargetId: null,
    direction: 'landscape',
    frameRate: 60,
    position: 'right',
    connecting: false,
    resolutionMode: 'auto',
    scaleMode: 'large',
    hiDPI: true,
    codec: 'jpeg',
  })
  const [activeSession, setActiveSession] = useState<RemoteSessionConfig | null>(null)
  const [controlledSessions, setControlledSessions] = useState<ControlledSessionBannerState[]>([])
  const activeControlledSession = controlledSessions[0] ?? null
  const [connectStage, setConnectStage] = useState<ConnectStage>('signaling')
  const [connectStartedAt, setConnectStartedAt] = useState<number | null>(null)
  const [pasteFileTransfer, setPasteFileTransfer] = useState<PasteFileTransferState | null>(null)
  const pasteDismissTimerRef = useRef<number | null>(null)
  const [liveMediaStream, setLiveMediaStream] = useState<MediaStream | null>(null)
  const [relayFrame, setRelayFrame] = useState<RelayFramePayload | null>(null)
  const [liveStats, setLiveStats] = useState<LiveStreamStats | null>(null)
  const [incomingRequest, setIncomingRequest] = useState<IncomingSessionRequest | null>(null)
  const [accessibilityTrusted, setAccessibilityTrusted] = useState<boolean | null>(null)
  const [screenRecordingGranted, setScreenRecordingGranted] = useState<boolean | null>(null)
  const screenRecordingGrantedRef = useRef<boolean>(false)

  const refreshPrivacyPermissions = useCallback(async (): Promise<PrivacyPermissionsReport | null> => {
    if (!isElectronRuntime || !window.easyRemoteNative?.checkPrivacyPermissions) return null
    try {
      const res = await window.easyRemoteNative.checkPrivacyPermissions()
      if (res?.ok && res.permissions) {
        const sr = res.permissions.screenRecording === 'granted'
        const ax = res.permissions.accessibility === 'granted'
        setScreenRecordingGranted(sr)
        screenRecordingGrantedRef.current = sr
        setAccessibilityTrusted(ax)
      }
      return res || null
    } catch {
      return null
    }
  }, [isElectronRuntime])

  useEffect(() => {
    if (!isElectronRuntime) return
    const onFocusOrVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refreshPrivacyPermissions()
    }
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)
    return () => {
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
    }
  }, [isElectronRuntime, refreshPrivacyPermissions])
  const [remoteControlUntrusted, setRemoteControlUntrusted] = useState<boolean>(false)
  const [remoteCaptureUntrusted, setRemoteCaptureUntrusted] = useState<boolean>(false)
  const [remoteDisplayModes, setRemoteDisplayModes] = useState<NativeDisplayMode[]>([])
  const [localAbilityMap, setLocalAbilityMap] = useState<Record<string, any> | null>(null)
  const [stunProbeResults, setStunProbeResults] = useState<Array<Record<string, any>>>([])
  const preferredStunUrlsRef = useRef<string[]>([])

  const [wakingDeviceIds, setWakingDeviceIds] = useState<string[]>([])
  const [localAllowAssist, setLocalAllowAssist] = useState<boolean>(true)
  const [localAssistCode, setLocalAssistCode] = useState<string>(() => generateAssistCode())

  const [fileTransferDeviceId, setFileTransferDeviceId] = useState<string | null>(null)
  const [localFiles, setLocalFiles] = useState<FileNode[]>(INITIAL_LOCAL_FILES)
  const [remoteFiles, setRemoteFiles] = useState<FileNode[]>(INITIAL_REMOTE_FILES)
  const [transferTasks, setTransferTasks] = useState<TransferTask[]>([])

  const [terminalDeviceId, setTerminalDeviceId] = useState<string | null>(null)
  const [chromeDeviceId, setChromeDeviceId] = useState<string | null>(null)
  const [cdpTunnels, setCdpTunnels] = useState<
    Record<string, { ruleId: string; localPort: number; remotePort: number; targetClientId: string }>
  >({})
  const [portMappingDeviceId, setPortMappingDeviceId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)
  const [settingsCategory, setSettingsCategory] = useState<SettingCategory>('general')
  const [signalingConnected, setSignalingConnected] = useState<boolean>(false)
  const [signalingRttMs, setSignalingRttMs] = useState<number>(0)
  const [rttHistory, setRttHistory] = useState<number[]>([])
  const [lanIps, setLanIps] = useState<string[]>([])
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'disconnected' | 'failed'>('connecting')
  const [remoteCursor, setRemoteCursor] = useState<RemoteCursorShape | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const signalingRef = useRef<SignalingClient | null>(null)
  const rtcRef = useRef<WebRTCSessionManager | null>(null)
  const pendingControllerSessionRef = useRef<{
    sessionId: string
    remoteClientId: string
  } | null>(null)
  const lastUntrustedNotifyRef = useRef<number>(0)
  const activeHostPeerIdRef = useRef<string | null>(null)
  const sessionFsmRef = useRef(createRemoteSessionStateMachine())
  const authFsmHandlersRef = useRef<{
    markAuthExpired: (reason?: string) => void
    markAuthKicked: (reason?: string) => void
  }>({
    markAuthExpired: () => {},
    markAuthKicked: () => {},
  })
  const activeHostDisplayIndexRef = useRef<number>(0)
  const activeHostNativeStreamIdRef = useRef<string | null>(null)
  const activeHostAudioStreamIdRef = useRef<string | null>(null)
  const cursorPollTimerRef = useRef<number | null>(null)
  const transferControlMapRef = useRef<Map<string, TransferTask['status']>>(new Map())
  const clipboardPullSeenRef = useRef<Set<string>>(new Set())
  const standaloneStartedRef = useRef<boolean>(false)
  const lastCursorHashRef = useRef<string>('')
  const activeSessionRef = useRef<RemoteSessionConfig | null>(null)
  const settingsRef = useRef<AppSettings>(settings)
  const activeControlledSessionRef = useRef<ControlledSessionBannerState | null>(null)
  const controlledSessionsRef = useRef<ControlledSessionBannerState[]>([])
  const activeVirtualDisplayIdRef = useRef<number | null>(null)
  const hostMicPlayerRef = useRef<NativeAudioPlayer | null>(null)
  const localAbilityMapRef = useRef<Record<string, any> | null>(null)
  const secondScreenRef = useRef<SecondScreenState>(secondScreen)
  const secondScreenFallbackRef = useRef<{
    stream: MediaStream | null
    timer: number | null
    watchdogTimer: number | null
    video: HTMLVideoElement | null
    pumpNow?: () => void
  } | null>(null)
  const secondScreenWatchdogRef = useRef<number | null>(null)
  const secondScreenFramesRef = useRef<number>(0)
  const secondScreenReconfigBusyRef = useRef<boolean>(false)
  const secondScreenPendingScreenRef = useRef<Record<string, any> | null>(null)
  const secondScreenRtcPeersRef = useRef<
    Map<string, { pc: RTCPeerConnection; dc: RTCDataChannel | null; sender: RTCRtpSender | null }>
  >(new Map())
  const secondScreenRtcStreamRef = useRef<{ displayId: number; stream: MediaStream } | null>(null)
  const secondScreenRtcSignalRef = useRef<
    ((token: string, receiverId: string, signal: any) => Promise<void>) | null
  >(null)
  const stopSecondScreenRtcPeersRef = useRef<((targetReceiverId?: string) => void) | null>(null)
  const reconfigureSecondScreenRef = useRef<
    ((w: number, h: number, orientation: 'landscape' | 'portrait', scaleMode?: SecondScreenScaleMode, receiverScr?: Record<string, any>) => Promise<void>) | null
  >(null)
  const startSecondScreenFallbackRef = useRef<
    ((token: string, virtualDisplayId: number, width: number, height: number, fps: number) => Promise<void>) | null
  >(null)
  const mediaPacketListenersRef = useRef<Set<(pkt: MediaPacketPayload) => void>>(new Set())
  const nativeMediaTransportRef = useRef<NativeMediaTransportClient | null>(null)
  const termOwnerMapRef = useRef<Map<string, string>>(new Map())
  const chromeOwnerClientIdRef = useRef<string | null>(null)
  const portOwnerMapRef = useRef<Map<string, string>>(new Map())
  const localTunnelRulesRef = useRef<
    Map<string, { targetClientId: string; remoteHost: string; remotePort: number; localPort: number }>
  >(new Map())
  const localTunnelConnsRef = useRef<
    Map<string, { ruleId: string; targetClientId: string; ready: boolean; queue: string[] }>
  >(new Map())
  const ruleBytesRef = useRef<Map<string, number>>(new Map())
  const ruleBytesFlushTimerRef = useRef<number | null>(null)
  const devicesRef = useRef<Device[]>([])
  const appLowPowerRef = useRef(false)
  const signalingConnectedRef = useRef(false)
  const lastRttUiUpdateAtRef = useRef(0)
  const lastDisplayedRttRef = useRef(0)
  const signalingRttMsRef = useRef(0)
  const [deviceSnapshots, setDeviceSnapshots] = useState<Record<string, string>>({})
  const portMappingsRef = useRef<PortMappingRule[]>([])
  const addPortMappingRef = useRef<
    ((rule: Omit<PortMappingRule, 'id' | 'bytesTransferred'>) => Promise<{ ok: boolean; ruleId?: string; localPort?: number; error?: string; code?: string }>) | null
  >(null)

  useEffect(() => {
    portMappingsRef.current = portMappings
  }, [portMappings])

  const recordRuleBytes = useCallback((ruleId: string, deltaBytes: number) => {
    if (!ruleId || deltaBytes <= 0) return
    const nextTotal = (ruleBytesRef.current.get(ruleId) || 0) + deltaBytes
    ruleBytesRef.current.set(ruleId, nextTotal)
    if (ruleBytesFlushTimerRef.current !== null) return
    ruleBytesFlushTimerRef.current = window.setTimeout(() => {
      ruleBytesFlushTimerRef.current = null
      const snapshot = new Map(ruleBytesRef.current)
      const fmt = (bytes: number) => {
        if (bytes < 1024) return `${bytes} B`
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
      }
      setPortMappings((prev) =>
        prev.map((r) => {
          const total = snapshot.get(r.id)
          if (total === undefined) return r
          const formatted = fmt(total)
          return r.bytesTransferred === formatted ? r : { ...r, bytesTransferred: formatted }
        })
      )
    }, 500)
  }, [])

  const updateRuleTunnelState = useCallback(
    (
      ruleId: string,
      patch: Partial<Pick<PortMappingRule, 'transportMode' | 'lastErrorCode' | 'lastError'>>
    ) => {
      if (!ruleId) return
      setPortMappings((prev) =>
        prev.map((r) => (r.id === ruleId ? { ...r, ...patch } : r))
      )
    },
    []
  )

  const buildTunnelWsUrl = useCallback(
    (baseSignalUrl: string, tunnelId: string, role: 'controller' | 'host', token?: string, accountToken?: string) => {
      const u = new URL(baseSignalUrl || DEFAULT_LOCAL_SIGNALING_URL)
      if (u.protocol === 'http:') u.protocol = 'ws:'
      else if (u.protocol === 'https:') u.protocol = 'wss:'
      u.pathname = API_PATHS.TUNNEL_WS
      u.search = ''
      u.searchParams.set('tunnelId', tunnelId)
      u.searchParams.set('role', role)
      if (token && String(token).trim()) {
        u.searchParams.set('token', String(token).trim())
      }
      if (accountToken && String(accountToken).trim()) {
        u.searchParams.set('accountToken', String(accountToken).trim())
      }
      return u.toString()
    },
    []
  )

  const isSelfLoopPortTarget = useCallback(
    (remoteHost: string, remotePort: number, signalUrl?: string) => {
      const p = Number(remotePort)
      if (!Number.isFinite(p) || p <= 0) return false
      const h = String(remoteHost || '127.0.0.1').trim().toLowerCase()
      const isLoopHost = h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0'
      let sigHost = ''
      let sigPort = 9446
      if (signalUrl) {
        try {
          const su = new URL(signalUrl)
          sigHost = String(su.hostname || '').trim().toLowerCase()
          sigPort = su.port ? Number(su.port) : su.protocol === 'https:' || su.protocol === 'wss:' ? 443 : 80
        } catch {
          // ignore
        }
      }
      if (!isLoopHost && (!sigHost || h !== sigHost)) return false
      return p === 9446 || p === 9447 || p === sigPort
    },
    []
  )

  useEffect(() => {
    settingsRef.current = settings
  }, [settings])

  useEffect(() => {
    controlledSessionsRef.current = controlledSessions
    activeControlledSessionRef.current = controlledSessions[0] ?? null
  }, [controlledSessions])

  const upsertControlledSession = useCallback((entry: ControlledSessionBannerState) => {
    setControlledSessions((prev) => {
      const filtered = prev.filter(
        (s) => s.sessionId !== entry.sessionId && s.fromClientId !== entry.fromClientId
      )
      return [entry, ...filtered]
    })
  }, [])

  const removeControlledSession = useCallback((sessionId?: string) => {
    setControlledSessions((prev) =>
      sessionId ? prev.filter((s) => s.sessionId !== sessionId) : []
    )
  }, [])

  const updatePasteFileTransfer = useCallback((next: PasteFileTransferState | null) => {
    if (pasteDismissTimerRef.current !== null) {
      window.clearTimeout(pasteDismissTimerRef.current)
      pasteDismissTimerRef.current = null
    }
    setPasteFileTransfer(next)
    if (next && next.status === 'done') {
      pasteDismissTimerRef.current = window.setTimeout(() => {
        pasteDismissTimerRef.current = null
        setPasteFileTransfer(null)
      }, 3500)
    }
  }, [])

  const dismissPasteFileTransfer = useCallback(() => {
    if (pasteDismissTimerRef.current !== null) {
      window.clearTimeout(pasteDismissTimerRef.current)
      pasteDismissTimerRef.current = null
    }
    setPasteFileTransfer(null)
  }, [])

  const markFirstFrameRendered = useCallback(() => {
    setConnectStage('connected')
  }, [])

  useEffect(() => {
    secondScreenRef.current = secondScreen
  }, [secondScreen])

  const transitionSessionFsm = useCallback(
    (next: RemoteSessionState, meta?: Record<string, unknown>) => {
      const fsm = sessionFsmRef.current
      if (fsm.getState() === next) return true
      return fsm.transition(next, meta).ok
    },
    []
  )

  const closeSessionFsm = useCallback((reason: string) => {
    const fsm = sessionFsmRef.current
    if (fsm.getState() === REMOTE_SESSION_STATES.IDLE) return
    fsm.transition(REMOTE_SESSION_STATES.CLOSING, { reason })
    fsm.transition(REMOTE_SESSION_STATES.CLOSED, { reason })
    fsm.transition(REMOTE_SESSION_STATES.IDLE, { reason })
    if (fsm.getState() !== REMOTE_SESSION_STATES.IDLE) {
      fsm.reset(REMOTE_SESSION_STATES.IDLE)
    }
  }, [])

  const closeDirectMediaTransport = useCallback(() => {
    if (nativeMediaTransportRef.current) {
      nativeMediaTransportRef.current.close()
      nativeMediaTransportRef.current = null
    }
  }, [])

  const openDirectMediaTransport = useCallback(
    (sessionId?: string): { hostWsUrl: string; mediaTunnelId: string } | null => {
      try {
        closeDirectMediaTransport()
        const cleanSess =
          String(sessionId || Date.now())
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 32) || String(Date.now())
        const mediaTunnelId = `media_${cleanSess}_${String(Date.now()).slice(-6)}`
        const sigUrl = settingsRef.current.signalingUrl
        const sigTok = settingsRef.current.signalingToken
        const accTok = settingsRef.current.account?.loggedIn ? settingsRef.current.account.token : ''
        const ctrlWsUrl = buildTunnelWsUrl(sigUrl, mediaTunnelId, 'controller', sigTok, accTok)
        const hostWsUrl = buildTunnelWsUrl(sigUrl, mediaTunnelId, 'host', sigTok, accTok)

        const transport = new NativeMediaTransportClient()
        let firstPktMarked = false
        transport.connect(
          ctrlWsUrl,
          (pkt) => {
            if (!firstPktMarked) {
              firstPktMarked = true
              setConnectionState('connected')
              setConnectStage('connected')
              transitionSessionFsm(REMOTE_SESSION_STATES.STREAMING_P2P, { source: 'direct_media_ws' })
            }
            for (const fn of mediaPacketListenersRef.current) fn(pkt)
          },
          (connected) => {
            if (!connected && activeSessionRef.current?.nativeDirectMedia) {
              setActiveSession((prev) => (prev ? { ...prev, nativeDirectMedia: false } : null))
            }
          }
        )
        nativeMediaTransportRef.current = transport
        return { hostWsUrl, mediaTunnelId }
      } catch {
        return null
      }
    },
    [buildTunnelWsUrl, closeDirectMediaTransport, transitionSessionFsm]
  )
  const remoteTermListenersRef = useRef<Set<(payload: { termId: string; data: string }) => void>>(
    new Set()
  )
  const remoteTermExitListenersRef = useRef<Set<(payload: { termId: string; code: number }) => void>>(
    new Set()
  )
  const remoteChromeFrameListenersRef = useRef<
    Set<
      (payload: {
        targetId: string
        data: string
        width: number
        height: number
        ts: number
        frameSeq?: number
        droppedFrames?: number
        windowSize?: number
        inFlight?: number
        ackRttMs?: number
      }) => void
    >
  >(new Set())
  const remoteChromeStateListenersRef = useRef<
    Set<(payload: { targetId: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loadError?: string | null }) => void>
  >(new Set())
  const remoteChromeStoppedListenersRef = useRef<Set<(payload: { reason?: string; code?: number }) => void>>(
    new Set()
  )

  useEffect(() => {
    activeSessionRef.current = activeSession
  }, [activeSession])

  useEffect(() => {
    localAbilityMapRef.current = localAbilityMap
  }, [localAbilityMap])

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const pushToast = useCallback(
    (type: ToastItem['type'], message: string) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      setToasts((prev) => [...prev.slice(-3), { id, type, message }])
      setTimeout(() => {
        dismissToast(id)
      }, 3400)
    },
    [dismissToast]
  )

  // Sync Electron native system info OR Web runtime environment telemetry
  useEffect(() => {
    const bridge = window.easyRemoteNative
    if (!bridge) {
      const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase()
      const webOs: DeviceOS = ua.includes('win') ? 'windows' : ua.includes('linux') ? 'linux' : 'macos'
      const osLabel =
        webOs === 'windows'
          ? 'Windows · 浏览器工作台'
          : webOs === 'linux'
            ? 'Linux · 浏览器工作台'
            : 'macOS · 浏览器工作台'
      const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? `${navigator.hardwareConcurrency} 逻辑核心`
        : 'Web 运行时'
      const memGb = typeof navigator !== 'undefined' ? (navigator as any).deviceMemory : undefined
      const screenRes =
        typeof window !== 'undefined' && window.screen?.width && window.screen?.height
          ? `${window.screen.width}×${window.screen.height}`
          : '1920×1080'

      setStaticDevices((prev) =>
        prev.map((d) =>
          d.isLocal
            ? {
                ...d,
                codeId: localCodeId,
                os: d.os || webOs,
                monitors:
                  d.monitors.length > 0
                    ? d.monitors
                    : [{ id: 'm-web-1', name: '当前主显示器', resolution: screenRes, refreshRate: 60, isPrimary: true }],
                specs: {
                  cpu: d.specs.cpu === '检测中...' ? cores : d.specs.cpu,
                  gpu: d.specs.gpu === '检测中...' ? 'WebGL 硬件合成' : d.specs.gpu,
                  memory: d.specs.memory === '检测中...' ? (memGb ? `${memGb} GB+` : '浏览器托管') : d.specs.memory,
                  networkCard: d.specs.networkCard === '检测中...' ? 'WebRTC P2P' : d.specs.networkCard,
                  osVersion: d.specs.osVersion === '检测中...' ? osLabel : d.specs.osVersion,
                },
              }
            : d
        )
      )
      return
    }
    let syncedTokenOnBoot = false
    const tryAutoSyncToken = () => {
      if (syncedTokenOnBoot || String(settingsRef.current.signalingToken || '').trim()) return
      syncedTokenOnBoot = true
      bridge.syncRelayToken?.().then((tokRes) => {
        if (tokRes?.ok && tokRes.token) {
          setSettings((prev) => ({
            ...prev,
            signalingToken: prev.signalingToken || tokRes.token!,
          }))
        }
      }).catch(() => {})
    }

    bridge.loadConfig?.().then((res) => {
      if (res?.ok && res.config && Object.keys(res.config).length > 0) {
        const querySignal = new URLSearchParams(window.location.search).get('signal')
        setSettings((prev) =>
          normalizeBackboneSettings({
            ...prev,
            ...res.config,
            account: {
              ...DEFAULT_SETTINGS.account,
              ...(prev.account || {}),
              ...(res.config.account || {}),
            },
            ...(querySignal ? { signalingUrl: querySignal } : {}),
            clientSecurityLockUnlocked: !res.config.clientSecurityLockEnabled,
          })
        )
      }
      if (!String(res?.config?.signalingToken || '').trim()) {
        tryAutoSyncToken()
      }
    }).catch(() => {
      tryAutoSyncToken()
    })

    bridge.getSystemInfo().then((info) => {
      setAccessibilityTrusted(info.accessibilityTrusted)
      const granted = info.screenRecordingStatus === 'granted'
      setScreenRecordingGranted(granted)
      screenRecordingGrantedRef.current = granted
      if (info.abilityMap) setLocalAbilityMap(info.abilityMap)
      if (info.defaultSignalingUrl) {
        const hasBuildCloudDefault = Boolean(String((import.meta as any)?.env?.VITE_DEFAULT_SIGNALING_URL || '').trim())
        setSettings((prev) => {
          const curUrl = String(prev.signalingUrl || '').trim()
          if (!curUrl || (curUrl === DEFAULT_LOCAL_SIGNALING_URL && !hasBuildCloudDefault)) {
            return { ...prev, signalingUrl: info.defaultSignalingUrl! }
          }
          return prev
        })
      }
      setStaticDevices((prev) =>
        prev.map((d) =>
          d.isLocal
            ? {
                ...d,
                name: info.hostname || d.name,
                codeId: localCodeId,
                os: info.os,
                ip: info.ip,
                macAddress: info.macAddress || d.macAddress,
                monitors: info.monitors.length > 0 ? info.monitors : d.monitors,
                specs: {
                  ...d.specs,
                  cpu: info.cpu,
                  memory: info.memory,
                  networkCard: info.networkCard,
                  osVersion: info.osVersion,
                },
              }
            : d
        )
      )
    })
  }, [localCodeId])

  // Sync preventSleep, closeAction, autoStart & proxy settings to Electron
  useEffect(() => {
    rtcRef.current?.setCustomRelayServers(
      toRtcIceServers(settings.customRelayServers || []),
      settings.preferCustomRelayFirst !== false
    )
  }, [settings.customRelayServers, settings.preferCustomRelayFirst])

  useEffect(() => {
    window.easyRemoteNative?.setPreventSleep(settings.preventSleep !== 'never')
  }, [settings.preventSleep])

  useEffect(() => {
    window.easyRemoteNative?.setCloseAction?.(settings.closeAction).catch(() => {})
  }, [settings.closeAction])

  useEffect(() => {
    window.easyRemoteNative
      ?.updateTrayStatus?.({
        online: signalingConnected,
        localId: localCodeId || '',
        activeControlledCount: controlledSessions.length,
        activeControllingCount: activeSession ? 1 : 0,
      })
      .catch(() => {})
  }, [signalingConnected, localCodeId, controlledSessions.length, activeSession])

  useEffect(() => {
    const applyLowPower = (lowPower: boolean) => {
      appLowPowerRef.current = lowPower
      signalingRef.current?.setLowPowerMode(lowPower)
    }
    const unsubPower = window.easyRemoteNative?.onAppPowerState?.((state) => {
      applyLowPower(Boolean(state?.lowPower))
    })
    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return
      const hasSession = Boolean(activeSessionRef.current || controlledSessionsRef.current.length > 0)
      const hidden = document.visibilityState !== 'visible'
      applyLowPower(!hasSession && hidden)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      unsubPower?.()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (!signalingConnected) return
    const timer = window.setInterval(() => {
      rtcRef.current?.prefetchIceCredentials(true).catch(() => {})
    }, 9.5 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [signalingConnected])

  useEffect(() => {
    const q = activeSession?.quality || 'hd'
    const tierCap = q === 'original' ? 25 : q === 'speed' ? 6 : 16
    const locked = Boolean(activeSession?.customBitrateEnabled)
    rtcRef.current?.setSoftBweConfig({
      enabled: !locked,
      maxMbps: locked ? activeSession?.customBitrateMbps || tierCap : tierCap,
    })
  }, [
    activeSession?.sessionId,
    activeSession?.quality,
    activeSession?.customBitrateEnabled,
    activeSession?.customBitrateMbps,
  ])

  useEffect(() => {
    window.easyRemoteNative?.setAutoStart?.(settings.autoStart).catch(() => {})
  }, [settings.autoStart])

  useEffect(() => {
    window.easyRemoteNative?.applyProxy?.(settings).catch(() => {})
  }, [settings.proxyMode, settings.proxyHost, settings.proxyPort])

  // Sync custom privacy unlock shortcut to Electron main globalShortcut
  useEffect(() => {
    if (!settings.unlockPrivacyShortcut) return
    window.easyRemoteNative
      ?.setPrivacyUnlockShortcut?.(toElectronAccelerator(settings.unlockPrivacyShortcut))
      .catch(() => {})
  }, [settings.unlockPrivacyShortcut])

  // Bidirectional rich clipboard sync (text + image + file + lazy file_ref) during active sessions
  useEffect(() => {
    const bridge = window.easyRemoteNative
    if (!bridge?.setClipboardSync) return
    const enabled = Boolean(activeSession?.clipboardSync)
    bridge.setClipboardSync(enabled).catch(() => {})
    if (!enabled) return
    const unsubClip = bridge.onClipboardChanged?.((clip) => {
      if (!clip?.text && !clip?.pngBase64 && !clip?.fileBase64 && !(clip?.kind === 'file_ref' && clip?.filePath)) return
      const targetId = activeSessionRef.current?.remoteClientId || activeHostPeerIdRef.current
      if (!targetId) return
      const payload = {
        type: 'clipboard:sync',
        kind: clip.kind || 'text',
        sourceClientId: clientId,
        text: clip.text,
        pngBase64: clip.pngBase64,
        filePath: clip.filePath,
        fileName: clip.fileName,
        fileBase64: clip.fileBase64,
        sizeBytes: clip.sizeBytes,
        ts: Date.now(),
      }
      const ch = payload.kind === 'text' || payload.kind === 'file_ref' ? STREAMER_CHANNELS.TEXT : STREAMER_CHANNELS.BINARY
      if (activeSessionRef.current?.remoteClientId) {
        if (!rtcRef.current?.sendChannelDirect(ch, payload)) {
          signalingRef.current?.send({
            type: 'relay:channel',
            toClientId: targetId,
            channel: ch,
            payload,
          })
        }
      } else {
        signalingRef.current?.send({
          type: 'relay:channel',
          toClientId: targetId,
          channel: ch,
          payload,
        })
      }
    })
    return () => {
      unsubClip?.()
      bridge.setClipboardSync(false).catch(() => {})
    }
  }, [activeSession?.clipboardSync, activeSession?.sessionId])

  // Initialize Signaling + WebRTC Manager
  useEffect(() => {
    const accTok = settings.account?.loggedIn ? settings.account.token || '' : ''
    const client = new SignalingClient(settings.signalingUrl, settings.signalingToken || '', accTok)
    const rtc = new WebRTCSessionManager(client)
    if (preferredStunUrlsRef.current.length > 0) {
      rtc.setPreferredStunServers(preferredStunUrlsRef.current)
    }
    rtc.setCustomRelayServers(
      toRtcIceServers(settings.customRelayServers || []),
      settings.preferCustomRelayFirst !== false
    )
    const relayNode =
      settings.backboneNodes?.find((n) => n.kind === 'aliyun' && n.url) ||
      settings.backboneNodes?.find((n) => n.kind !== 'lan' && n.url)
    if (relayNode?.url) {
      const httpBase = relayNode.url
        .replace(/^wss:/i, 'https:')
        .replace(/^ws:/i, 'http:')
        .replace(/\/ws\/?$/i, '')
        .replace(/\/+$/, '')
      rtc.setFallbackIceEndpoint(httpBase, relayNode.authToken || settings.signalingToken || '', accTok)
    }
    signalingRef.current = client
    rtcRef.current = rtc

    const unsubMedia = window.easyRemoteNative?.onMediaPacket?.((pkt) => {
      const ss = secondScreenRef.current
      if (pkt.packetType === 5) {
        if (pkt.status?.event === 'accessibility_untrusted') {
          setAccessibilityTrusted(false)
          pushToast('error', 'Mac 未授予 Electron「辅助功能」权限，触控无法操作桌面，请开启权限')
          return
        }
        if (ss.active && ss.token && pkt.streamId === `ss_${ss.token}` && pkt.status && pkt.status.ok === false) {
          const errText = String(pkt.status.error || 'native_capture_failed')
          console.warn('[SecondScreen] native media stream failed:', errText)
          if (secondScreenWatchdogRef.current !== null) {
            window.clearTimeout(secondScreenWatchdogRef.current)
            secondScreenWatchdogRef.current = null
          }
          window.easyRemoteNative?.stopNativeMediaStream?.(`ss_${ss.token}`).catch(() => {})
          void startSecondScreenFallbackRef.current?.(
            ss.token,
            ss.virtualDisplayId || 0,
            ss.width || 1280,
            ss.height || 720,
            ss.frameRate || 60
          )
        }
        return
      }
      if (pkt.packetType === 6) {
        if (ss.active && ss.token && pkt.streamId === `ss_${ss.token}`) {
          if (secondScreenWatchdogRef.current !== null) {
            window.clearTimeout(secondScreenWatchdogRef.current)
            secondScreenWatchdogRef.current = null
          }
          const cnt = Number(pkt.framesSent || secondScreenFramesRef.current + 1)
          secondScreenFramesRef.current = cnt
          setSecondScreen((prev) =>
            prev.active && prev.token === ss.token
              ? { ...prev, framesSent: cnt, captureEngine: 'native', lastError: undefined }
              : prev
          )
        }
        return
      }
      if (ss.active && ss.token && pkt.streamId === `ss_${ss.token}`) {
        if (secondScreenWatchdogRef.current !== null) {
          window.clearTimeout(secondScreenWatchdogRef.current)
          secondScreenWatchdogRef.current = null
        }
        secondScreenFramesRef.current += 1
        const nextCount = secondScreenFramesRef.current
        if (nextCount === 1 || nextCount % 15 === 0) {
          setSecondScreen((prev) =>
            prev.active && prev.token === ss.token
              ? { ...prev, framesSent: nextCount, captureEngine: 'native', lastError: undefined }
              : prev
          )
        }
        client.send({
          type: 'second_screen:frame',
          token: ss.token,
          packetType: pkt.packetType,
          codecId: pkt.codecId,
          timestampMs: pkt.timestampMs,
          base64: pkt.base64,
        })
        return
      }
      const target = activeHostPeerIdRef.current
      if (target && (pkt.streamId === 'main-remote' || pkt.streamId === 'main-audio')) {
        let sentDirect = false
        if (pkt.bytes && pkt.bytes.byteLength > 0) {
          sentDirect = rtc.sendBinaryMediaFrame(
            pkt.packetType,
            pkt.codecId,
            pkt.timestampMs,
            pkt.bytes,
            pkt.streamId
          )
        } else {
          sentDirect = rtc.sendChannelDirect(STREAMER_CHANNELS.BINARY, {
            type: 'dc:media_packet',
            streamId: pkt.streamId,
            packetType: pkt.packetType,
            codecId: pkt.codecId,
            timestampMs: pkt.timestampMs,
            base64: pkt.base64,
          })
        }
        if (!sentDirect) {
          const base64Payload = pkt.base64 || (pkt.bytes ? uint8ToBase64(pkt.bytes) : '')
          client.send({
            type: 'relay:media_packet',
            toClientId: target,
            packetType: pkt.packetType,
            codecId: pkt.codecId,
            timestampMs: pkt.timestampMs,
            base64: base64Payload,
          })
        }
      }
    })

    const stopHostAuxLoops = () => {
      if (cursorPollTimerRef.current !== null) {
        window.clearInterval(cursorPollTimerRef.current)
        cursorPollTimerRef.current = null
      }
      lastCursorHashRef.current = ''
      if (activeHostNativeStreamIdRef.current) {
        window.easyRemoteNative?.stopNativeMediaStream?.(activeHostNativeStreamIdRef.current).catch(() => {})
        activeHostNativeStreamIdRef.current = null
      }
      if (activeHostAudioStreamIdRef.current) {
        window.easyRemoteNative?.stopNativeMediaStream?.(activeHostAudioStreamIdRef.current).catch(() => {})
        activeHostAudioStreamIdRef.current = null
      }
      rtc.setHostVideoPaused(false)
    }

    const startHostCursorAndAudio = (peerClientId: string) => {
      stopHostAuxLoops()
      const bridge = window.easyRemoteNative
      if (!bridge) return

      // Start 48kHz CoreAudio system audio loopback stream automatically when TCC is granted
      if (screenRecordingGrantedRef.current) {
        bridge
          .startNativeMediaStream?.({
            streamId: 'main-audio',
            displayId: 0,
            audioOnly: true,
            captureAudio: true,
          })
          .then((r) => {
            if (r?.ok) activeHostAudioStreamIdRef.current = 'main-audio'
          })
          .catch(() => {})
      }

      // 200ms dynamic cursor shape synchronization with FNV-1a deduplication & overlap guard
      let cursorPollBusy = false
      cursorPollTimerRef.current = window.setInterval(async () => {
        if (cursorPollBusy || activeHostPeerIdRef.current !== peerClientId) return
        cursorPollBusy = true
        try {
          const res = await bridge.injectInput({
            type: 'get_cursor_info',
            lastHash: lastCursorHashRef.current,
          })
          if (res?.changed && res.shapeHash && res.pngBase64) {
            lastCursorHashRef.current = res.shapeHash
            rtc.sendControl({
              type: 'cursor:shape',
              shapeHash: res.shapeHash,
              hotspotX: res.hotspotX || 0,
              hotspotY: res.hotspotY || 0,
              width: res.width || 16,
              height: res.height || 16,
              pngBase64: res.pngBase64,
            })
          }
        } catch {
          // ignore cursor poll failure
        } finally {
          cursorPollBusy = false
        }
      }, 200)
    }

    const executeHostRpc = createHostRpcHandler({
      termOwnerMapRef,
      chromeOwnerClientIdRef,
      portOwnerMapRef,
      settingsRef,
      activeHostDisplayIndexRef,
      activeHostAudioStreamIdRef,
      activeHostNativeStreamIdRef,
      screenRecordingGrantedRef,
      activeHostPeerIdRef,
      isAuthorizedSnapshotPeer: (fromCid) =>
        devicesRef.current.some(
          (d) => d.isLivePeer && d.clientId === fromCid && Boolean(d.isSameAccount)
        ),
      onNativeVideoActive: (active) => rtc.setHostVideoPaused(active),
      buildTunnelWsUrl,
    })

    const handleIncomingControl = async (msg: Record<string, any>, peerClientId?: string) => {
      if (msg.type === 'term:output') {
        for (const fn of remoteTermListenersRef.current) {
          fn({ termId: msg.termId, data: msg.data })
        }
        return
      }
      if (msg.type === 'term:exit') {
        for (const fn of remoteTermExitListenersRef.current) {
          fn({ termId: msg.termId, code: Number(msg.code ?? 0) })
        }
        return
      }
      if (msg.type === 'chrome:frame') {
        for (const fn of remoteChromeFrameListenersRef.current) {
          fn({
            targetId: msg.targetId,
            data: msg.data,
            width: msg.width,
            height: msg.height,
            ts: msg.ts,
            frameSeq: msg.frameSeq,
            droppedFrames: msg.droppedFrames,
            windowSize: msg.windowSize,
            inFlight: msg.inFlight,
            ackRttMs: msg.ackRttMs,
          })
        }
        return
      }
      if (msg.type === 'chrome:state') {
        for (const fn of remoteChromeStateListenersRef.current) {
          fn(msg as any)
        }
        return
      }
      if (msg.type === 'chrome:stopped') {
        for (const fn of remoteChromeStoppedListenersRef.current) {
          fn({ reason: msg.reason, code: msg.code })
        }
        return
      }
      if (msg.type === 'stream:reconfigure') {
        if (msg.switchHostDisplay && msg.width && msg.height && window.easyRemoteNative) {
          await window.easyRemoteNative.injectInput({
            type: 'set_display_mode',
            width: Number(msg.width),
            height: Number(msg.height),
          })
        }
        const bweMbps = msg.maxBitrateMbps ?? msg.bitrateMbps
        await rtc.applyHostStreamConstraints({
          width: msg.width ? Number(msg.width) : undefined,
          height: msg.height ? Number(msg.height) : undefined,
          fps: msg.fps ? Number(msg.fps) : undefined,
          maxBitrateMbps: bweMbps ? Number(bweMbps) : undefined,
          followHost: Boolean(msg.followHost),
        })
        if (msg.quality || msg.fps) {
          rtc.configureRelayQuality(msg.quality || 'hd', Number(msg.fps || 30))
        }
        if (peerClientId && !msg.bweReason) {
          client.send({
            type: 'channel:event',
            toClientId: peerClientId,
            payload: {
              type: 'stream:reconfigured',
              width: msg.width,
              height: msg.height,
              fps: msg.fps,
            },
          })
        }
        return
      }

      if (msg.type === 'clipboard:sync') {
        const baseReceiveDir = (settingsRef.current.fileReceiveDir || '~/Downloads/EasyRemote')
          .trim()
          .replace(/\/+$/, '') || '~/Downloads/EasyRemote'
        const clipboardDir = `${baseReceiveDir}/Clipboard`
        if (msg.kind === 'image' && msg.pngBase64) {
          await window.easyRemoteNative?.clipboardWriteImage?.(msg.pngBase64)
        } else if (msg.kind === 'file' && msg.fileBase64) {
          const fname = msg.fileName || `clipboard_${Date.now()}.bin`
          const txId = `clip_${Date.now()}`
          const approxBytes = Math.floor((msg.fileBase64.length * 3) / 4)
          updatePasteFileTransfer({
            id: txId,
            fileName: fname,
            direction: 'download',
            progress: 40,
            speedMBps: 0,
            totalBytes: approxBytes,
            status: 'running',
            targetPath: clipboardDir,
          })
          try {
            await window.easyRemoteNative?.clipboardWriteFile?.({
              fileName: fname,
              base64: msg.fileBase64,
              targetDir: clipboardDir,
            })
            updatePasteFileTransfer({
              id: txId,
              fileName: fname,
              direction: 'download',
              progress: 100,
              speedMBps: 0,
              totalBytes: approxBytes,
              status: 'done',
              targetPath: clipboardDir,
            })
          } catch (err: any) {
            const detail = classifyFileWriteError(err)
            updatePasteFileTransfer({
              id: txId,
              fileName: fname,
              direction: 'download',
              progress: 0,
              speedMBps: 0,
              totalBytes: approxBytes,
              status: 'error',
              targetPath: clipboardDir,
              errorDetail: detail,
            })
            pushToast('error', `剪贴板文件写入失败：${detail}`)
          }
        } else if (msg.kind === 'file_ref' && msg.filePath) {
          const sourceId = peerClientId || msg.sourceClientId
          const fileName = msg.fileName || `clipboard_${Date.now()}.bin`
          const totalBytes = Number(msg.sizeBytes || 0)
          const pullKey = `${msg.filePath}:${totalBytes}`
          if (!clipboardPullSeenRef.current.has(pullKey)) {
            clipboardPullSeenRef.current.add(pullKey)
            if (!window.easyRemoteNative?.fsTransferInit || !sourceId) {
              pushToast('info', `对端复制了大文件 ${fileName}，请在桌面端或文件传输窗口拉取`)
            } else if (totalBytes > 200 * 1024 * 1024) {
              pushToast('warning', `剪贴板文件 ${fileName} 超过 200MB 自动拉取上限，请使用文件传输窗口`)
            } else {
              void (async () => {
                const toastTxId = `clip_ref_${Date.now()}`
                const startedAt = Date.now()
                try {
                  updatePasteFileTransfer({
                    id: toastTxId,
                    fileName,
                    direction: 'download',
                    progress: 2,
                    speedMBps: 0,
                    totalBytes,
                    status: 'running',
                    targetPath: clipboardDir,
                  })
                  const initRes = await window.easyRemoteNative!.fsTransferInit({
                    targetDir: clipboardDir,
                    fileName,
                    totalBytes,
                    conflict: 'rename',
                  })
                  if (initRes?.ok && !initRes.skipped) {
                    let offset = Number(initRes.offset || 0)
                    const chunkLen = 128 * 1024
                    while (offset < totalBytes) {
                      const chunkRes = await client.requestRpc<{
                        ok: boolean
                        eof: boolean
                        base64: string
                      }>(sourceId, 'fs:read_file', {
                        path: msg.filePath,
                        offset,
                        length: chunkLen,
                      })
                      if (!chunkRes?.ok || !chunkRes.base64) break
                      await window.easyRemoteNative!.fsTransferChunk({
                        transferId: initRes.transferId,
                        offset,
                        base64: chunkRes.base64,
                      })
                      const decodedBytes = Math.floor((chunkRes.base64.length * 3) / 4)
                      offset += Math.max(decodedBytes, 1)
                      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
                      const speed = Number((offset / 1048576 / elapsedSec).toFixed(1))
                      const pct = totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 99
                      updatePasteFileTransfer({
                        id: toastTxId,
                        fileName,
                        direction: 'download',
                        progress: pct,
                        speedMBps: speed,
                        totalBytes,
                        status: 'running',
                        targetPath: clipboardDir,
                      })
                      if (chunkRes.eof) break
                    }
                    const doneRes = await window.easyRemoteNative!.fsTransferComplete({
                      transferId: initRes.transferId,
                    })
                    updatePasteFileTransfer({
                      id: toastTxId,
                      fileName,
                      direction: 'download',
                      progress: 100,
                      speedMBps: 0,
                      totalBytes,
                      status: 'done',
                      targetPath: clipboardDir,
                    })
                    if (doneRes?.path) {
                      await window.easyRemoteNative!.clipboardWrite(doneRes.path)
                      pushToast('success', `剪贴板大文件已就绪：${fileName}（路径已写入剪贴板）`)
                    }
                  }
                } catch (err: any) {
                  const detail = classifyFileWriteError(err)
                  updatePasteFileTransfer({
                    id: toastTxId,
                    fileName,
                    direction: 'download',
                    progress: 0,
                    speedMBps: 0,
                    totalBytes,
                    status: 'error',
                    targetPath: clipboardDir,
                    errorDetail: detail,
                  })
                  pushToast('error', `剪贴板大文件拉取失败：${detail}`)
                }
              })()
            }
          }
        } else if (typeof msg.text === 'string') {
          await window.easyRemoteNative?.clipboardWrite?.(msg.text)
        }
        return
      }

      if (msg.type === 'transport:switch_relay') {
        rtc.switchToRelay('host')
        return
      }

      if (msg.type === 'SimpleAction.privacyScreen') {
        await window.easyRemoteNative?.setPrivacyScreen?.({
          mode: msg.mode || 'off',
          screensaverPreset: msg.screensaverPreset,
          customWallpaper: msg.customWallpaper,
        })
        return
      }

      if (msg.type === 'SimpleAction.muteAudio') {
        await window.easyRemoteNative?.setSystemMute?.(Boolean(msg.muted))
        return
      }

      if (msg.type === 'SimpleAction.lockScreen') {
        await window.easyRemoteNative?.lockScreen?.()
        return
      }

      if (msg.type === 'SimpleAction.drawOverlay') {
        await window.easyRemoteNative?.drawOverlay?.({
          action: msg.action || 'stroke',
          stroke: msg.stroke,
        })
        return
      }

      if (msg.type === 'cursor:shape' && msg.pngBase64) {
        setRemoteCursor({
          shapeHash: msg.shapeHash,
          hotspotX: Number(msg.hotspotX || 0),
          hotspotY: Number(msg.hotspotY || 0),
          width: Number(msg.width || 16),
          height: Number(msg.height || 16),
          pngBase64: msg.pngBase64,
        })
        return
      }

      if (msg.type === 'SimpleAction.selectDisplay') {
        const idx = Math.max(0, Number(msg.displayIndex || 0))
        activeHostDisplayIndexRef.current = idx
        await window.easyRemoteNative?.selectCaptureDisplay?.(idx)
        await rtc.switchHostCaptureDisplay().catch(() => {})
        if (activeHostNativeStreamIdRef.current && window.easyRemoteNative) {
          const src = await window.easyRemoteNative.getCaptureSourceId().catch(() => null)
          if (src?.displayId) {
            await window.easyRemoteNative.startNativeMediaStream({
              streamId: 'main-remote',
              displayId: src.displayId,
              width: src.width || 1920,
              height: src.height || 1080,
              fps: 60,
              bitrate: 18_000_000,
              codec: 'h264',
              captureAudio: true,
            })
          }
        }
        return
      }

      if (window.easyRemoteNative && typeof msg.type === 'string') {
        const cmdWithDisplay =
          msg.displayIndex === undefined && msg.displayId === undefined
            ? { ...msg, displayIndex: activeHostDisplayIndexRef.current }
            : msg
        const res = await window.easyRemoteNative.injectInput(cmdWithDisplay)
        if (
          res &&
          res.trusted === false &&
          (msg.type === 'mouse_down' || msg.type === 'key_event' || msg.type === 'shortcut')
        ) {
          const now = Date.now()
          if (peerClientId && now - lastUntrustedNotifyRef.current > 4000) {
            lastUntrustedNotifyRef.current = now
            client.send({
              type: 'channel:event',
              toClientId: peerClientId,
              payload: { type: 'control:untrusted' },
            })
          }
        }
      }
    }

    rtc.onRemoteStream = (stream) => {
      setLiveMediaStream(stream)
      setConnectionState('connected')
      setConnectStage('first_frame')
      transitionSessionFsm(
        activeSessionRef.current?.highSpeedTransit
          ? REMOTE_SESSION_STATES.STREAMING_TURN
          : REMOTE_SESSION_STATES.STREAMING_P2P,
        { source: 'webrtc_stream' }
      )
    }
    rtc.onRelayFrame = (frame) => {
      setRelayFrame(frame)
      setConnectionState('connected')
      setConnectStage('connected')
      transitionSessionFsm(REMOTE_SESSION_STATES.STREAMING_WS, { source: 'relay_frame' })
    }
    rtc.onStats = (stats) => setLiveStats(stats)
    rtc.onConnectStage = (stage) => {
      setConnectStage(stage)
    }
    rtc.onConnectionState = (st) => {
      if (st === 'connected') setConnectionState('connected')
      else if (st === 'failed') {
        setConnectionState('failed')
        transitionSessionFsm(REMOTE_SESSION_STATES.RECONNECTING, { reason: 'ice_failed' })
      } else if (st === 'disconnected') {
        setConnectionState('disconnected')
        transitionSessionFsm(REMOTE_SESSION_STATES.RECONNECTING, { reason: 'ice_disconnected' })
      } else if (st === 'connecting' || st === 'new') setConnectionState('connecting')
    }
    rtc.onIceRestarting = (attempt, maxAttempts) => {
      setConnectionState('connecting')
      transitionSessionFsm(REMOTE_SESSION_STATES.RECONNECTING, {
        reason: 'ice_restart',
        attempt,
        maxAttempts,
      })
    }
    rtc.onTransportChange = (path) => {
      const mappedState =
        path === 'relay-tcp'
          ? REMOTE_SESSION_STATES.STREAMING_WS
          : path === 'relay-turn'
            ? REMOTE_SESSION_STATES.STREAMING_TURN
            : REMOTE_SESSION_STATES.STREAMING_P2P
      transitionSessionFsm(mappedState, { path })
      setActiveSession((prev) =>
        prev ? { ...prev, transportPath: path, highSpeedTransit: path === 'relay-tcp' } : null
      )
    }
    rtc.onControlMessage = (msg) => {
      handleIncomingControl(msg, activeHostPeerIdRef.current || undefined)
    }
    rtc.onChannelRpc = (reqId, channelName, action, payload) => {
      executeHostRpc(action, payload, activeHostPeerIdRef.current || '', (ok, dataOrErr) => {
        rtc.replyChannelRpc(channelName, reqId, ok, dataOrErr)
      })
    }
    rtc.onBinaryMediaPacket = (pkt) => {
      setConnectionState('connected')
      setConnectStage('connected')
      transitionSessionFsm(
        activeSessionRef.current?.highSpeedTransit
          ? REMOTE_SESSION_STATES.STREAMING_TURN
          : REMOTE_SESSION_STATES.STREAMING_P2P,
        { source: 'binary_media_packet' }
      )
      for (const fn of mediaPacketListenersRef.current) fn(pkt)
    }
    rtc.onMicAudioPacket = ({ base64, sampleRate }) => {
      if (!hostMicPlayerRef.current) {
        hostMicPlayerRef.current = new NativeAudioPlayer()
      }
      hostMicPlayerRef.current.setConfig(true, 90)
      hostMicPlayerRef.current.feedPcmInt16Base64(base64, sampleRate || 16000, 1)
    }

    const unsubPrivacy = window.easyRemoteNative?.onPrivacyDismissed?.(() => {
      pushToast('info', '本地通过快捷键退出了隐私防偷窥遮罩')
    })

    const unsubStatus = client.onStatusChange((connected, rttMs, ips) => {
      const wasConnected = signalingConnectedRef.current
      signalingConnectedRef.current = connected
      signalingRttMsRef.current = rttMs
      if (wasConnected !== connected) {
        setSignalingConnected(connected)
      }
      setLanIps((prev) =>
        prev.length === ips.length && prev.every((v, i) => v === ips[i]) ? prev : ips
      )
      if (!connected) {
        lastDisplayedRttRef.current = 0
        lastRttUiUpdateAtRef.current = 0
        setSignalingRttMs(0)
        setRttHistory((prev) => (prev.length === 0 ? prev : []))
        return
      }
      if (!wasConnected) {
        void rtc.prefetchIceCredentials().catch(() => {})
      }
      if (appLowPowerRef.current || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) {
        return
      }
      const now = Date.now()
      const rttDelta = Math.abs(lastDisplayedRttRef.current - rttMs)
      const elapsed = now - lastRttUiUpdateAtRef.current
      if (lastRttUiUpdateAtRef.current === 0 || rttDelta >= 4 || elapsed >= 15_000) {
        lastDisplayedRttRef.current = rttMs
        lastRttUiUpdateAtRef.current = now
        setSignalingRttMs(rttMs)
        if (rttMs > 0) {
          setRttHistory((prev) => [...prev.slice(-19), rttMs])
        }
      }
    })

    // Forward local Electron PTY stdout & exit to remote controller via P2P TEXT_DATA_CHANNEL first
    const unsubTerm = window.easyRemoteNative?.onTermOutput(({ termId, data }) => {
      const ownerClientId = termOwnerMapRef.current.get(termId)
      if (ownerClientId) {
        const sentDirect =
          ownerClientId === activeHostPeerIdRef.current &&
          rtc.sendChannelDirect(STREAMER_CHANNELS.TEXT, { type: 'term:output', termId, data })
        if (!sentDirect) {
          client.send({
            type: 'channel:event',
            toClientId: ownerClientId,
            payload: { type: 'term:output', termId, data },
          })
        }
      }
    })
    const unsubTermExit = window.easyRemoteNative?.onTermExit(({ termId, code }) => {
      const ownerClientId = termOwnerMapRef.current.get(termId)
      termOwnerMapRef.current.delete(termId)
      if (ownerClientId) {
        const sentDirect =
          ownerClientId === activeHostPeerIdRef.current &&
          rtc.sendChannelDirect(STREAMER_CHANNELS.TEXT, { type: 'term:exit', termId, code })
        if (!sentDirect) {
          client.send({
            type: 'channel:event',
            toClientId: ownerClientId,
            payload: { type: 'term:exit', termId, code },
          })
        }
      }
    })

    // Forward local Chrome screencast frames & nav state to remote controller
    const unsubChromeFrame = window.easyRemoteNative?.onChromeFrame((frame) => {
      const ownerClientId = chromeOwnerClientIdRef.current
      if (!ownerClientId) return
      const payload = { type: 'chrome:frame', ...frame }
      const sentDirect =
        ownerClientId === activeHostPeerIdRef.current &&
        rtc.sendChannelDirect(STREAMER_CHANNELS.BINARY, payload)
      if (!sentDirect) {
        client.send({
          type: 'channel:event',
          toClientId: ownerClientId,
          payload,
        })
      }
    })
    const unsubChromeState = window.easyRemoteNative?.onChromeState((state) => {
      const ownerClientId = chromeOwnerClientIdRef.current
      if (ownerClientId) {
        client.send({
          type: 'channel:event',
          toClientId: ownerClientId,
          payload: { type: 'chrome:state', ...state },
        })
      }
    })
    const unsubChromeStopped = window.easyRemoteNative?.onChromeStopped((info) => {
      const ownerClientId = chromeOwnerClientIdRef.current
      chromeOwnerClientIdRef.current = null
      if (ownerClientId) {
        client.send({
          type: 'channel:event',
          toClientId: ownerClientId,
          payload: { type: 'chrome:stopped', ...info },
        })
      }
    })

    // Host side: forward remote TCP socket chunks back to controller
    const unsubRemotePortData = window.easyRemoteNative?.onRemotePortData(({ connId, base64 }) => {
      const owner = portOwnerMapRef.current.get(connId)
      if (owner) {
        client.send({
          type: 'channel:event',
          toClientId: owner,
          payload: { type: 'port:data', connId, base64 },
        })
      }
    })
    const unsubRemotePortClosed = window.easyRemoteNative?.onRemotePortClosed(({ connId }) => {
      const owner = portOwnerMapRef.current.get(connId)
      portOwnerMapRef.current.delete(connId)
      if (owner) {
        client.send({
          type: 'channel:event',
          toClientId: owner,
          payload: { type: 'port:closed', connId },
        })
      }
    })

    // Controller side: bridge local listening sockets (e.g. 127.0.0.1:9222 CDP tunnel) -> host
    const unsubLocalPortConnect = window.easyRemoteNative?.onLocalPortConnect(({ ruleId, connId }) => {
      const rule = localTunnelRulesRef.current.get(ruleId)
      if (!rule) {
        window.easyRemoteNative?.portCloseLocal(ruleId, connId).catch(() => {})
        return
      }
      if (isSelfLoopPortTarget(rule.remoteHost, rule.remotePort, settingsRef.current.signalingUrl)) {
        updateRuleTunnelState(ruleId, {
          lastErrorCode: 'PORT_SELF_LOOP',
          lastError: '禁止映射 EasyRemote 信令或发现自身端口（自环保护）',
        })
        pushToast('warning', '已拦截端口自环：禁止映射信令/发现端口 (9446/9447)')
        window.easyRemoteNative?.portCloseLocal(ruleId, connId).catch(() => {})
        return
      }
      const tunnelId = `t_${connId.replace(/[^a-zA-Z0-9_-]/g, '')}`
      const connState = {
        ruleId,
        targetClientId: rule.targetClientId,
        ready: false,
        queue: [] as string[],
      }
      localTunnelConnsRef.current.set(connId, connState)
      client
        .requestRpc(rule.targetClientId, 'port:open', {
          connId,
          host: rule.remoteHost || '127.0.0.1',
          port: rule.remotePort,
          tunnelId,
          binary: Boolean(window.easyRemoteNative?.portAttachBinary),
        })
        .then(async (res: any) => {
          const cur = localTunnelConnsRef.current.get(connId)
          if (!cur) return
          if (!res?.ok) {
            localTunnelConnsRef.current.delete(connId)
            const errCode = String(res?.code || 'PORT_ERROR')
            const errMsg = String(res?.error || '连接远端端口失败')
            updateRuleTunnelState(ruleId, {
              lastErrorCode: errCode,
              lastError: errMsg,
            })
            if (errCode === 'PORT_REFUSED') {
              pushToast('warning', `远端端口 ${rule.remotePort} 未监听 (ECONNREFUSED)`)
            } else if (errCode === 'PORT_SELF_LOOP') {
              pushToast('warning', errMsg)
            } else {
              pushToast('error', `端口映射连接失败：${errMsg}`)
            }
            window.easyRemoteNative?.portCloseLocal(ruleId, connId).catch(() => {})
            return
          }
          if (res.mode === 'binary' && window.easyRemoteNative?.portAttachBinary) {
            try {
              const ctrlWsUrl = buildTunnelWsUrl(
                settingsRef.current.signalingUrl,
                tunnelId,
                'controller',
                settingsRef.current.signalingToken,
                settingsRef.current.account?.loggedIn ? settingsRef.current.account.token : ''
              )
              const attached = await window.easyRemoteNative.portAttachBinary(ruleId, connId, ctrlWsUrl)
              if (attached?.ok) {
                localTunnelConnsRef.current.delete(connId)
                updateRuleTunnelState(ruleId, {
                  transportMode: 'binary',
                  lastErrorCode: undefined,
                  lastError: undefined,
                })
                return
              }
            } catch {
              // fall through to close on binary attach failure
            }
            localTunnelConnsRef.current.delete(connId)
            updateRuleTunnelState(ruleId, {
              lastErrorCode: 'BINARY_TUNNEL_FAILED',
              lastError: '二进制隧道 WebSocket 握手失败',
            })
            window.easyRemoteNative?.portCloseLocal(ruleId, connId).catch(() => {})
            return
          }
          await window.easyRemoteNative?.portResumeLegacy?.(ruleId, connId).catch(() => {})
          updateRuleTunnelState(ruleId, {
            transportMode: 'json',
            lastErrorCode: undefined,
            lastError: undefined,
          })
          cur.ready = true
          while (cur.queue.length > 0) {
            const b64 = cur.queue.shift()!
            recordRuleBytes(cur.ruleId, Math.floor(b64.length * 0.75))
            client.requestRpc(cur.targetClientId, 'port:data', { connId, base64: b64 }).catch(() => {})
          }
        })
        .catch((err: any) => {
          localTunnelConnsRef.current.delete(connId)
          updateRuleTunnelState(ruleId, {
            lastErrorCode: 'PORT_ERROR',
            lastError: err?.message || '端口隧道握手超时',
          })
          window.easyRemoteNative?.portCloseLocal(ruleId, connId).catch(() => {})
        })
    })
    const unsubLocalPortStats = window.easyRemoteNative?.onLocalPortStats?.(({ ruleId, bytes }) => {
      recordRuleBytes(ruleId, bytes)
    })
    const unsubLocalPortData = window.easyRemoteNative?.onLocalPortData(({ connId, base64 }) => {
      const conn = localTunnelConnsRef.current.get(connId)
      if (!conn) return
      if (!conn.ready) {
        conn.queue.push(base64)
      } else {
        recordRuleBytes(conn.ruleId, Math.floor(base64.length * 0.75))
        client.requestRpc(conn.targetClientId, 'port:data', { connId, base64 }).catch(() => {})
      }
    })
    const unsubLocalPortClosed = window.easyRemoteNative?.onLocalPortClosed(({ connId }) => {
      const conn = localTunnelConnsRef.current.get(connId)
      if (conn) {
        localTunnelConnsRef.current.delete(connId)
        client.requestRpc(conn.targetClientId, 'port:close', { connId }).catch(() => {})
      }
    })

    const unsubMsg = client.onMessage(async (msg) => {
      if (msg.type === 'peers:list' && Array.isArray(msg.peers)) {
        setLivePeers(msg.peers)
        if (Array.isArray(msg.offlineDevices)) {
          setOfflineBoundPeers(msg.offlineDevices)
        }
        return
      }

      if (msg.type === 'session:kicked') {
        authFsmHandlersRef.current.markAuthKicked('session_kicked')
        const curAcc = settingsRef.current.account || DEFAULT_SETTINGS.account
        updateSettings({ account: { ...curAcc, loggedIn: false, token: undefined }, clearAccountToken: true } as any)
        pushToast('warning', msg.message || '当前设备已被同账号其他端移除下线')
        return
      }

      if (msg.type === 'auth:required') {
        authFsmHandlersRef.current.markAuthExpired('auth_required')
        const curAcc = settingsRef.current.account || DEFAULT_SETTINGS.account
        if (curAcc.loggedIn || curAcc.token) {
          updateSettings({ account: { ...curAcc, loggedIn: false, token: undefined }, clearAccountToken: true } as any)
          pushToast('warning', msg.message || '当前节点账号登录凭证无效或已过期，请重新登录')
        }
        return
      }

      if (msg.type === 'local:action' && msg.requestId) {
        const handleLocalAction = createLocalActionHandler({
          clientId,
          devicesRef,
          portMappingsRef,
          settingsRef,
          addPortMappingRef,
          sendSignalingMessage: (payload) => client.send(payload),
        })
        await handleLocalAction(msg)
        return
      }

      if (msg.type === 'session:incoming') {
        const curSettings = settingsRef.current
        const localAccountId = curSettings.account?.loggedIn ? curSettings.account.accountId : ''
        const isSameAccount = Boolean(
          msg.sameAccount || (localAccountId && msg.fromAccountId && localAccountId === msg.fromAccountId)
        )

        if (isSameAccount && !curSettings.allowSameAccountControl) {
          client.send({
            type: 'session:reject',
            toClientId: msg.fromClientId,
            sessionId: msg.sessionId,
            message: '被控端已关闭「允许同账号免确认控制本设备」',
          })
          return
        }

        // Same-account unattended control (or verified assist-code match): auto-accept like UURemote.
        if (msg.autoAccept && (!isSameAccount || curSettings.allowSameAccountControl)) {
          if (isElectronRuntime) {
            const info = await window.easyRemoteNative?.getSystemInfo?.().catch(() => null)
            if (info) {
              const granted = info.screenRecordingStatus === 'granted'
              screenRecordingGrantedRef.current = granted
              setScreenRecordingGranted(granted)
            }
            upsertControlledSession({
              sessionId: msg.sessionId,
              fromClientId: msg.fromClientId,
              fromName: msg.fromName,
              mode: msg.mode || 'control',
              sameAccount: isSameAccount,
              startedAt: Date.now(),
            })
            void rtc.preacquireDisplayStream().catch(() => {})
            client.send({
              type: 'session:accept',
              toClientId: msg.fromClientId,
              sessionId: msg.sessionId,
            })
            pushToast(
              'info',
              `已自动接受「${msg.fromName}」的${isSameAccount ? '同账号免确认' : '验证码'}远程连接`
            )
            return
          }
          // Browser runtime requires a user gesture for getDisplayMedia().
          setIncomingRequest({
            sessionId: msg.sessionId,
            fromClientId: msg.fromClientId,
            fromName: msg.fromName,
            fromOs: msg.fromOs,
            mode: msg.mode || 'control',
            sameAccount: isSameAccount,
            reason: 'web_gesture',
          })
          return
        }

        setIncomingRequest({
          sessionId: msg.sessionId,
          fromClientId: msg.fromClientId,
          fromName: msg.fromName,
          fromOs: msg.fromOs,
          mode: msg.mode || 'control',
          sameAccount: false,
          reason: msg.reason || 'confirmation',
        })
        return
      }

      if (msg.type === 'session:accept') {
        const pending = pendingControllerSessionRef.current
        if (pending && pending.sessionId === msg.sessionId) {
          setConnectStage('ice_stun')
          transitionSessionFsm(REMOTE_SESSION_STATES.HANDSHAKING, { sessionId: msg.sessionId })
          try {
            await rtc.startAsController(msg.sessionId, msg.fromClientId, {
              highSpeedTransit: Boolean(activeSessionRef.current?.highSpeedTransit),
              localAbilityMap: localAbilityMapRef.current || undefined,
            })

            const curSet = settingsRef.current
            const sessNow = activeSessionRef.current
            // Auto Virtual Display when enabled in settings
            if (curSet.autoVirtualDisplay && sessNow && !sessNow.isLoopback) {
              client
                .requestRpc<{ ok?: boolean; displayId?: number }>(
                  msg.fromClientId,
                  'system:create_virtual_display',
                  {
                    width: window.screen?.width || 1920,
                    height: window.screen?.height || 1080,
                    refreshRate: 60,
                    hiDPI: false,
                  }
                )
                .then((vd) => {
                  if (vd?.ok && vd.displayId) {
                    activeVirtualDisplayIdRef.current = vd.displayId
                    pushToast('info', '已自动为本次远控创建匹配分辨率虚拟屏')
                  }
                })
                .catch(() => {})
            }

            // Auto Privacy Screen when defaultPrivacyMode is configured
            if (curSet.defaultPrivacyMode && curSet.defaultPrivacyMode !== 'off' && sessNow && !sessNow.isLoopback) {
              client
                .requestRpc(msg.fromClientId, 'system:privacy_screen', {
                  mode: curSet.defaultPrivacyMode,
                  screensaverPreset: sessNow.screensaverPreset,
                  customWallpaper: curSet.customPrivacyWallpaper || '',
                })
                .catch(() => {})
              if (sessNow.remoteMute) {
                client.requestRpc(msg.fromClientId, 'system:mute', { muted: true }).catch(() => {})
              }
              pushToast('info', '已按安全设置自动启用被控端防窥遮罩')
            }

            // Default Native Hardware Engine (ScreenCaptureKit + VideoToolbox) for macOS Electron peers
            if (curSet.preferNativeEngine && isElectronRuntime && sessNow?.deviceOs === 'macos') {
              const codecChoice = sessNow.nativeCodec || 'hevc'
              const followHost = (sessNow.resolutionMode ?? 'controlled') === 'controlled'
              const phys = getPhysicalCaptureSize(3840, 2160)
              const defaultMbps =
                sessNow.customBitrateMbps ||
                (sessNow.quality === 'original' ? 50 : sessNow.quality === 'speed' ? 4 : 16)
              const direct = openDirectMediaTransport(msg.sessionId)
              client
                .requestRpc<{ ok?: boolean }>(msg.fromClientId, 'system:start_native_media', {
                  codec: codecChoice,
                  fps: sessNow.fps || 60,
                  followHost,
                  width: followHost ? undefined : phys.width,
                  height: followHost ? undefined : phys.height,
                  bitrate: Math.round(defaultMbps * 1_000_000),
                  colorMode: sessNow.colorMode || 'normal',
                  hdr: Boolean(sessNow.hdrEnabled),
                  directMediaWsUrl: direct?.hostWsUrl,
                })
                .then((nm) => {
                  if (nm?.ok) {
                    setActiveSession((prev) =>
                      prev && prev.sessionId === msg.sessionId
                        ? {
                            ...prev,
                            nativeEngineEnabled: true,
                            nativeCodec: codecChoice,
                            nativeDirectMedia: Boolean(direct?.hostWsUrl),
                            transportPath: 'native-hw',
                          }
                        : prev
                    )
                  } else {
                    closeDirectMediaTransport()
                  }
                })
                .catch(() => {
                  closeDirectMediaTransport()
                })
            }

            // Launch quick app if entered via Quick Launch card
            const targetAppName =
              sessNow?.launchAppName ||
              (sessNow?.launchAppId
                ? staticDevices.find((d) => d.id === sessNow.deviceId)?.quickApps.find((a) => a.id === sessNow.launchAppId)
                    ?.name
                : '')
            if (targetAppName) {
              client
                .requestRpc<{ ok?: boolean; error?: string }>(msg.fromClientId, 'system:launch_app', {
                  appName: targetAppName,
                })
                .then((res) => {
                  if (res && !res.ok) {
                    pushToast('warning', `远端启动「${targetAppName}」失败：${res.error || '未找到应用'}`)
                  }
                })
                .catch(() => {
                  pushToast('warning', `远端启动「${targetAppName}」失败`)
                })
            }
          } catch (err: any) {
            pushToast('error', `流媒体启动失败：${err?.message || '未知错误'}`)
          }
        }
        return
      }

      if (msg.type === 'session:takeover') {
        closeSessionFsm('takeover')
        rtc.cleanup()
        stopHostAuxLoops()
        activeHostPeerIdRef.current = null
        removeControlledSession()
        setLiveMediaStream(null)
        setRelayFrame(null)
        setLiveStats(null)
        setActiveSession(null)
        pushToast('warning', msg.message || '当前远控会话已被其他端接管')
        return
      }

      if (msg.type === 'negotiate:info') {
        const remoteAbilities = msg.abilityMap?.abilities || {}
        const localAbilities = localAbilityMapRef.current?.abilities || {}
        const negotiated = {
          privacyScreen: Boolean(remoteAbilities.ff_system_metrics_private_screen),
          autoLock: Boolean(remoteAbilities.ff_system_metrics_auto_lock),
          resumableFileTransfer: Boolean(remoteAbilities.ff_file_transfer_ftp2_resumable),
          virtualDisplay: Boolean(remoteAbilities.ff_capture_setting_auto_create_virtual_display),
          clipboardSync: Boolean(localAbilities.remote_clipboard_v5 || remoteAbilities.remote_clipboard_v5),
          tmuxTerminal: Boolean(remoteAbilities.ct_terminal_tmux),
          portMapping: Boolean(remoteAbilities.ct_portmapping),
          h265Codec: Boolean(remoteAbilities.codec_h265),
          relayTransport: true,
        }
        rtc.setNegotiatedAbilities(negotiated)
        setActiveSession((prev) => (prev ? { ...prev, negotiatedAbilities: negotiated } : null))
        return
      }

      if (msg.type === 'relay:frame') {
        rtc.handleIncomingRelayFrame({
          dataUrl: msg.dataUrl,
          width: msg.width,
          height: msg.height,
          ts: msg.ts,
          seq: msg.seq,
        })
        return
      }

      if (msg.type === 'relay:media_packet') {
        const pkt: MediaPacketPayload = {
          packetType: msg.packetType,
          codecId: msg.codecId,
          timestampMs: msg.timestampMs,
          base64: msg.base64 || '',
        }
        setConnectionState('connected')
        setConnectStage('connected')
        transitionSessionFsm(REMOTE_SESSION_STATES.STREAMING_WS, { source: 'relay_media_packet' })
        for (const fn of mediaPacketListenersRef.current) fn(pkt)
        return
      }

      if (msg.type === 'second_screen:client_joined' || msg.type === 'second_screen:resize') {
        const scr = msg.screen && typeof msg.screen === 'object' ? msg.screen : null
        const incomingScale: SecondScreenScaleMode | undefined =
          scr?.scaleMode === 'large' || scr?.scaleMode === 'balanced' || scr?.scaleMode === 'compact'
            ? scr.scaleMode
            : undefined
        const receiverInfo: SecondScreenReceiverDevice | undefined = scr
          ? {
              label: String(scr.deviceLabel || '移动设备'),
              cssWidth: Number(scr.cssWidth || 0),
              cssHeight: Number(scr.cssHeight || 0),
              physWidth: Number(scr.physWidth || 0),
              physHeight: Number(scr.physHeight || 0),
              dpr: Number(scr.dpr || 1),
              orientation: scr.orientation === 'portrait' ? 'portrait' : 'landscape',
              scaleMode: incomingScale,
            }
          : undefined
        setSecondScreen((prev) => ({
          ...prev,
          clientConnected: true,
          ...(receiverInfo ? { receiverDevice: receiverInfo } : {}),
          ...(incomingScale ? { scaleMode: incomingScale } : {}),
        }))
        const ssCur = secondScreenRef.current
        if (ssCur.active && scr && ssCur.resolutionMode !== 'manual') {
          const effectiveScale = incomingScale || ssCur.scaleMode
          const spec = computeVirtualDisplaySpec(scr, ssCur.hiDPI !== false, effectiveScale)
          const curW = Number(ssCur.width || 0)
          const curH = Number(ssCur.height || 0)
          const needsResize =
            Math.abs(spec.width - curW) > 16 ||
            Math.abs(spec.height - curH) > 16 ||
            spec.orientation !== ssCur.direction ||
            spec.scaleMode !== ssCur.scaleMode
          if (needsResize && reconfigureSecondScreenRef.current) {
            if (secondScreenReconfigBusyRef.current) {
              secondScreenPendingScreenRef.current = scr
            } else {
              void reconfigureSecondScreenRef.current(spec.width, spec.height, spec.orientation, spec.scaleMode, scr)
            }
          }
        }
        const tok = ssCur.token
        if (tok) {
          window.easyRemoteNative?.requestNativeKeyframe?.(`ss_${tok}`).catch(() => {})
          secondScreenFallbackRef.current?.pumpNow?.()
        }
        if (msg.type === 'second_screen:client_joined') {
          pushToast(
            'success',
            receiverInfo
              ? `「${receiverInfo.label}」(${receiverInfo.cssWidth}×${receiverInfo.cssHeight} @${receiverInfo.dpr}x) 已接入无线副屏`
              : '移动设备已接入无线副屏扩展桌面！'
          )
        }
        return
      }

      if (msg.type === 'second_screen:request_keyframe') {
        const tok = secondScreenRef.current.token
        if (tok) {
          window.easyRemoteNative?.requestNativeKeyframe?.(`ss_${tok}`).catch(() => {})
          secondScreenFallbackRef.current?.pumpNow?.()
        }
        return
      }

      if (msg.type === 'second_screen:rtc' && msg.token && msg.signal) {
        void secondScreenRtcSignalRef.current?.(
          String(msg.token),
          String(msg.receiverId || 'default'),
          msg.signal
        )
        return
      }

      if (msg.type === 'second_screen:client_left') {
        if (msg.receiverId) {
          stopSecondScreenRtcPeersRef.current?.(String(msg.receiverId))
        } else {
          stopSecondScreenRtcPeersRef.current?.()
        }
        if (msg.remainingReceivers === undefined || Number(msg.remainingReceivers) === 0) {
          setSecondScreen((prev) => ({ ...prev, clientConnected: false }))
        }
        return
      }

      if (msg.type === 'second_screen:input' && msg.payload && window.easyRemoteNative) {
        const res = await window.easyRemoteNative.injectInput({
          ...msg.payload,
          displayId: msg.virtualDisplayId || secondScreenRef.current.virtualDisplayId || 0,
        })
        if (res && res.trusted === false) {
          setAccessibilityTrusted(false)
          if (secondScreenRef.current.token) {
            client.send({
              type: 'second_screen:toast',
              token: secondScreenRef.current.token,
              level: 'warn',
              message: 'Mac 未开启「辅助功能」权限，触控已被拦截；请在 Mac 系统设置中开启 Electron',
            })
          }
        }
        return
      }

      if (msg.type === 'relay:channel' && msg.payload) {
        if (msg.payload.type === 'transport:switch_relay') {
          activeHostPeerIdRef.current = msg.fromClientId
          rtc.switchToRelay('host')
          return
        }
        handleIncomingControl(msg.payload, msg.fromClientId)
        return
      }

      if (msg.type === 'session:reject' || msg.type === 'session:error') {
        closeSessionFsm(msg.type)
        pushToast('error', msg.message || '对方拒绝了远程连接')
        setActiveSession(null)
        setLiveMediaStream(null)
        setRelayFrame(null)
        return
      }

      if (msg.type === 'session:close') {
        closeSessionFsm('remote_close')
        if (msg.lockHost || (activeSessionRef.current?.autoLockOnDisconnect && !activeSessionRef.current?.remoteClientId)) {
          window.easyRemoteNative?.lockScreen?.()
        }
        window.easyRemoteNative?.setPrivacyScreen?.({ mode: 'off' }).catch(() => {})
        window.easyRemoteNative?.setSystemMute?.(false).catch(() => {})
        rtc.cleanup()
        stopHostAuxLoops()
        activeHostPeerIdRef.current = null
        removeControlledSession(msg.sessionId)
        setLiveMediaStream(null)
        setRelayFrame(null)
        setLiveStats(null)
        setRemoteCursor(null)
        setActiveSession(null)
        pushToast('info', '对端已结束远程会话')
        return
      }

      if (msg.type === 'webrtc:offer') {
        try {
          activeHostPeerIdRef.current = msg.fromClientId
          if (isElectronRuntime && !screenRecordingGrantedRef.current) {
            client.send({
              type: 'channel:event',
              toClientId: msg.fromClientId,
              payload: { type: 'capture:untrusted' },
            })
          }
          await rtc.handleOfferAsHost(msg.sessionId, msg.fromClientId, msg.sdp, {
            forceTurnRelay: Boolean(msg.forceTurnRelay),
            iceRestart: Boolean(msg.iceRestart),
          })
          if (isElectronRuntime && !msg.iceRestart) {
            startHostCursorAndAudio(msg.fromClientId)
          }
        } catch (err: any) {
          const reason = err?.message || '用户取消了授权或缺少屏幕录制权限'
          pushToast('error', `共享屏幕失败：${reason}`)
          client.send({
            type: 'session:reject',
            toClientId: msg.fromClientId,
            sessionId: msg.sessionId,
            message: `被控端屏幕采集失败：${reason}`,
          })
        }
        return
      }

      if (msg.type === 'webrtc:answer') {
        await rtc.handleAnswer(msg.sdp)
        return
      }

      if (msg.type === 'webrtc:ice') {
        await rtc.handleIceCandidate(msg.candidate, msg.sessionId)
        return
      }

      if (msg.type === 'channel:event' && msg.payload) {
        if (msg.payload.type === 'term:output') {
          for (const fn of remoteTermListenersRef.current) {
            fn({ termId: msg.payload.termId, data: msg.payload.data })
          }
          return
        }
        if (msg.payload.type === 'term:exit') {
          for (const fn of remoteTermExitListenersRef.current) {
            fn({ termId: msg.payload.termId, code: Number(msg.payload.code ?? 0) })
          }
          return
        }
        if (msg.payload.type === 'chrome:frame') {
          for (const fn of remoteChromeFrameListenersRef.current) {
            fn({
              targetId: msg.payload.targetId,
              data: msg.payload.data,
              width: msg.payload.width,
              height: msg.payload.height,
              ts: msg.payload.ts,
              frameSeq: msg.payload.frameSeq,
              droppedFrames: msg.payload.droppedFrames,
              windowSize: msg.payload.windowSize,
              inFlight: msg.payload.inFlight,
              ackRttMs: msg.payload.ackRttMs,
            })
          }
          return
        }
        if (msg.payload.type === 'chrome:state') {
          for (const fn of remoteChromeStateListenersRef.current) {
            fn(msg.payload as any)
          }
          return
        }
        if (msg.payload.type === 'chrome:stopped') {
          for (const fn of remoteChromeStoppedListenersRef.current) {
            fn({ reason: msg.payload.reason, code: msg.payload.code })
          }
          return
        }
        if (msg.payload.type === 'port:data') {
          const conn = localTunnelConnsRef.current.get(msg.payload.connId)
          if (conn && msg.payload.base64) {
            recordRuleBytes(conn.ruleId, Math.floor(String(msg.payload.base64).length * 0.75))
            window.easyRemoteNative?.portWriteLocal(conn.ruleId, msg.payload.connId, msg.payload.base64).catch(() => {})
          }
          return
        }
        if (msg.payload.type === 'port:closed') {
          const conn = localTunnelConnsRef.current.get(msg.payload.connId)
          if (conn) {
            localTunnelConnsRef.current.delete(msg.payload.connId)
            window.easyRemoteNative?.portCloseLocal(conn.ruleId, msg.payload.connId).catch(() => {})
          }
          return
        }
        if (msg.payload.type === 'control:untrusted') {
          setRemoteControlUntrusted(true)
          return
        }
        if (msg.payload.type === 'capture:untrusted') {
          setRemoteCaptureUntrusted(true)
          return
        }
        if (msg.payload.type === 'stream:reconfigured') {
          const desc =
            msg.payload.width && msg.payload.height
              ? `${msg.payload.width}×${msg.payload.height}`
              : ''
          const fpsTxt = msg.payload.fps ? `${msg.payload.fps} FPS` : ''
          pushToast('success', `远端串流已切换 ${[desc, fpsTxt].filter(Boolean).join(' · ')}`)
          return
        }
        handleIncomingControl(msg.payload, msg.fromClientId)
        return
      }

      // Handle incoming RPC requests when acting as host
      if (msg.type === 'channel:rpc' && msg.requestId) {
        executeHostRpc(msg.action, msg.payload || {}, msg.fromClientId, (ok, dataOrErr) => {
          client.send({
            type: 'channel:rpc_response',
            toClientId: msg.fromClientId,
            requestId: msg.requestId,
            ok,
            data: ok ? dataOrErr : undefined,
            error: ok ? undefined : String(dataOrErr),
          })
        })
      }
    })

    const holdCloudBoot =
      !isElectronRuntime &&
      isRemoteCloudUrl(settings.signalingUrl) &&
      !settings.account?.loggedIn &&
      !settings.signalingToken
    if (!holdCloudBoot) {
      client.connect()
    }
    return () => {
      if (secondScreenWatchdogRef.current !== null) {
        window.clearTimeout(secondScreenWatchdogRef.current)
        secondScreenWatchdogRef.current = null
      }
      if (secondScreenFallbackRef.current) {
        if (secondScreenFallbackRef.current.timer !== null) {
          window.clearInterval(secondScreenFallbackRef.current.timer)
        }
        if (secondScreenFallbackRef.current.watchdogTimer !== null) {
          window.clearTimeout(secondScreenFallbackRef.current.watchdogTimer)
        }
        secondScreenFallbackRef.current.stream?.getTracks().forEach((t) => t.stop())
        if (secondScreenFallbackRef.current.video) {
          secondScreenFallbackRef.current.video.srcObject = null
          secondScreenFallbackRef.current.video.remove()
        }
        secondScreenFallbackRef.current = null
      }
      stopHostAuxLoops()
      unsubStatus()
      unsubTerm?.()
      unsubTermExit?.()
      unsubChromeFrame?.()
      unsubChromeState?.()
      unsubChromeStopped?.()
      unsubRemotePortData?.()
      unsubRemotePortClosed?.()
      unsubLocalPortConnect?.()
      unsubLocalPortData?.()
      unsubLocalPortClosed?.()
      unsubLocalPortStats?.()
      unsubMedia?.()
      unsubPrivacy?.()
      unsubMsg()
      rtc.cleanup()
      client.disconnect()
    }
  }, [])

  // Update signaling URL or auth token when changed in settings
  useEffect(() => {
    const accTok = settings.account?.loggedIn ? settings.account.token || '' : ''
    const holdCloud =
      !isElectronRuntime &&
      isRemoteCloudUrl(settings.signalingUrl) &&
      !settings.account?.loggedIn &&
      !settings.signalingToken
    signalingRef.current?.setUrl(settings.signalingUrl, settings.signalingToken || '', accTok, !holdCloud)
  }, [isElectronRuntime, settings.signalingUrl, settings.signalingToken, settings.account?.loggedIn, settings.account?.token])

  // Register/refresh local peer metadata whenever system info or assist toggle updates
  useEffect(() => {
    const localDev = staticDevices.find((d) => d.isLocal) ?? staticDevices[0]
    const detectedOs: DeviceOS =
      window.easyRemoteNative?.platform === 'win32'
        ? 'windows'
        : window.easyRemoteNative?.platform === 'linux'
          ? 'linux'
          : 'macos'

    signalingRef.current?.setRegisterPayload({
      clientId,
      codeId: localCodeId,
      ephemeral: Boolean(standaloneDesktop),
      name: localDev?.name || (isElectronRuntime ? 'EasyRemote 桌面宿主' : 'Web 浏览器端'),
      os: localDev?.os || detectedOs,
      runtime: isElectronRuntime ? 'electron' : 'web',
      accountId: settings.account?.loggedIn ? settings.account.accountId : '',
      accountToken: settings.account?.loggedIn ? settings.account.token || '' : '',
      allowSameAccountControl: settings.allowSameAccountControl,
      macAddress: localDev?.macAddress || '',
      specs: localDev?.specs || INITIAL_DEVICES[0].specs,
      monitors: localDev?.monitors || INITIAL_DEVICES[0].monitors,
      allowAssist: localAllowAssist,
      assistCode: localAssistCode,
      capabilities: {
        screenCapture: true,
        inputInjection: isElectronRuntime,
        realFs: isElectronRuntime,
        realTerminal: isElectronRuntime,
        realPortForward: isElectronRuntime,
      },
      abilityMap: localAbilityMap || undefined,
    })
  }, [
    clientId,
    isElectronRuntime,
    localAbilityMap,
    localAllowAssist,
    localAssistCode,
    localCodeId,
    settings.account?.accountId,
    settings.account?.token,
    settings.account?.loggedIn,
    settings.allowSameAccountControl,
    staticDevices,
  ])

  // Merge real same-account live peers with local/demo devices
  const devices = useMemo<Device[]>(() => {
    const localAccountId = settings.account?.loggedIn ? settings.account.accountId : ''
    const remoteLiveDevices: Device[] = livePeers
      .filter((p) => {
        if (p.clientId === clientId) return false
        if (!localAccountId) return false
        return p.accountId === localAccountId
      })
      .map((p) => ({
        id: `live-${p.clientId}`,
        clientId: p.clientId,
        isLivePeer: true,
        accountId: p.accountId,
        isSameAccount: true,
        allowSameAccountControl: p.allowSameAccountControl !== false,
        macAddress: p.macAddress || undefined,
        runtime: p.runtime,
        capabilities: {
          screenCapture: Boolean(p.capabilities?.screenCapture ?? true),
          inputInjection: Boolean(p.capabilities?.inputInjection),
          realFs: Boolean(p.capabilities?.realFs),
          realTerminal: Boolean(p.capabilities?.realTerminal),
          realPortForward: Boolean(p.capabilities?.realPortForward),
        },
        codeId: p.codeId,
        name: p.name,
        os: p.os || 'macos',
        category: 'mine',
        status: p.status || 'online',
        controlledBy: p.controlledBy || undefined,
        controlledByClientId: p.controlledByClientId || undefined,
        wallpaper:
          p.runtime === 'electron'
            ? 'linear-gradient(135deg, #06283D 0%, #0B66DD 52%, #0EFFAF 100%)'
            : 'linear-gradient(135deg, #172554 0%, #3A7BFC 65%, #38BDF8 100%)',
        specs: {
          cpu: p.specs?.cpu || '实时在线节点',
          gpu: p.specs?.gpu || (p.runtime === 'electron' ? '硬件加速采集' : '浏览器媒体采集'),
          memory: p.specs?.memory || '实时状态',
          networkCard: p.specs?.networkCard || 'WebSocket + WebRTC',
          osVersion: p.specs?.osVersion || (p.runtime === 'electron' ? 'Electron Desktop' : 'Web Browser'),
        },
        monitors:
          p.monitors && p.monitors.length > 0
            ? p.monitors
            : [{ id: 'm1', name: '实时捕获屏', resolution: '1920×1080', refreshRate: 60, isPrimary: true }],
        quickApps: [],
        latencyMs: signalingRttMsRef.current || 8,
        ip: p.ip || '127.0.0.1',
      }))

    const onlineIds = new Set(livePeers.map((p) => p.clientId))
    const offlineHistoryDevices: Device[] = localAccountId
      ? offlineBoundPeers
          .filter((p) => p.clientId !== clientId && !onlineIds.has(p.clientId))
          .map((p) => ({
            id: `offline-${p.clientId}`,
            clientId: p.clientId,
            codeId: p.codeId,
            name: p.name,
            os: p.os || 'macos',
            category: 'mine',
            accountId: localAccountId,
            isSameAccount: true,
            isOfflineHistory: true,
            lastSeenAt: p.lastSeenAt,
            macAddress: p.macAddress || undefined,
            runtime: p.runtime,
            status: p.macAddress ? 'sleeping' : 'offline',
            wallpaper: 'linear-gradient(135deg, #1E272E 0%, #34495E 60%, #485460 100%)',
            specs: {
              cpu: p.specs?.cpu || '离线绑定设备',
              gpu: p.specs?.gpu || '历史硬件记录',
              memory: p.specs?.memory || '-',
              networkCard: p.specs?.networkCard || '-',
              osVersion: p.specs?.osVersion || '离线',
            },
            monitors:
              p.monitors && p.monitors.length > 0
                ? p.monitors
                : [{ id: 'm1', name: '主显示器', resolution: '1920×1080', refreshRate: 60, isPrimary: true }],
            quickApps: [],
            latencyMs: 0,
            ip: p.ip || '-',
          }))
      : []

    return isElectronRuntime
      ? [...remoteLiveDevices, ...staticDevices, ...offlineHistoryDevices]
      : [...remoteLiveDevices, ...offlineHistoryDevices]
  }, [clientId, isElectronRuntime, livePeers, offlineBoundPeers, settings.account?.accountId, settings.account?.loggedIn, staticDevices])

  useEffect(() => {
    if (standaloneDesktop) return
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          devices: staticDevices,
          selectedDeviceId,
          favorites,
          settings: {
            ...settings,
            clientSecurityLockUnlocked: !settings.clientSecurityLockEnabled,
          },
          portMappings,
        })
      )
    } catch {
      // ignore storage quota errors
    }
  }, [staticDevices, selectedDeviceId, favorites, settings, portMappings, standaloneDesktop])

  const selectedDevice = devices.find((d) => d.id === selectedDeviceId) ?? devices[0]

  useEffect(() => {
    devicesRef.current = devices
  }, [devices])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      window.easyRemoteNative?.saveConfig?.(patch).catch(() => {})
      return next
    })
  }, [])


  const respondIncomingRequest = useCallback(
    async (accept: boolean) => {
      if (!incomingRequest) return
      const req = incomingRequest
      const client = signalingRef.current
      if (accept) {
        try {
          if (!isElectronRuntime || !screenRecordingGrantedRef.current) {
            await rtcRef.current?.preacquireDisplayStream()
          }
          upsertControlledSession({
            sessionId: req.sessionId,
            fromClientId: req.fromClientId,
            fromName: req.fromName,
            mode: req.mode || 'control',
            sameAccount: Boolean(req.sameAccount),
            startedAt: Date.now(),
          })
          client?.send({
            type: 'session:accept',
            toClientId: req.fromClientId,
            sessionId: req.sessionId,
          })
          pushToast('success', `已同意「${req.fromName}」的远程连接并开始共享屏幕`)
        } catch (err: any) {
          pushToast('warning', `未开始共享屏幕：${err?.message || '已取消授权'}`)
          client?.send({
            type: 'session:reject',
            toClientId: req.fromClientId,
            sessionId: req.sessionId,
            message: '被控端未完成屏幕共享授权',
          })
        }
      } else {
        client?.send({
          type: 'session:reject',
          toClientId: req.fromClientId,
          sessionId: req.sessionId,
          message: `被控端拒绝了来自 ${req.fromName} 的控制请求`,
        })
      }
      setIncomingRequest(null)
    },
    [incomingRequest, isElectronRuntime, pushToast, upsertControlledSession]
  )

  const cleanupHostControlledHardware = useCallback(() => {
    window.easyRemoteNative?.injectInput?.({ type: 'release_all_mouse' }).catch(() => {})
    window.easyRemoteNative?.setPrivacyScreen?.({ mode: 'off' }).catch(() => {})
    window.easyRemoteNative?.setSystemMute?.(false).catch(() => {})
    if (cursorPollTimerRef.current !== null) {
      window.clearInterval(cursorPollTimerRef.current)
      cursorPollTimerRef.current = null
    }
    if (activeHostNativeStreamIdRef.current) {
      window.easyRemoteNative?.stopNativeMediaStream?.(activeHostNativeStreamIdRef.current).catch(() => {})
      activeHostNativeStreamIdRef.current = null
    }
    if (activeHostAudioStreamIdRef.current) {
      window.easyRemoteNative?.stopNativeMediaStream?.(activeHostAudioStreamIdRef.current).catch(() => {})
      activeHostAudioStreamIdRef.current = null
    }
    activeHostPeerIdRef.current = null
    rtcRef.current?.cleanup()
  }, [])

  const disconnectControlledSession = useCallback(
    (sessionId?: string) => {
      const list = controlledSessionsRef.current
      const controlled = sessionId
        ? list.find((s) => s.sessionId === sessionId)
        : list[0] || activeControlledSessionRef.current
      if (!controlled) return
      signalingRef.current?.send({
        type: 'session:close',
        toClientId: controlled.fromClientId,
        sessionId: controlled.sessionId,
      })
      const remaining = list.filter((s) => s.sessionId !== controlled.sessionId)
      removeControlledSession(controlled.sessionId)
      if (remaining.length === 0) {
        cleanupHostControlledHardware()
      }
      pushToast('info', `已断开「${controlled.fromName}」的远程控制`)
    },
    [cleanupHostControlledHardware, pushToast, removeControlledSession]
  )

  const disconnectAllControlledSessions = useCallback(() => {
    const list = controlledSessionsRef.current
    if (list.length === 0) return
    for (const s of list) {
      signalingRef.current?.send({
        type: 'session:close',
        toClientId: s.fromClientId,
        sessionId: s.sessionId,
      })
    }
    removeControlledSession()
    cleanupHostControlledHardware()
    pushToast('info', `已断开全部 ${list.length} 路远程控制`)
  }, [cleanupHostControlledHardware, pushToast, removeControlledSession])

  const {
    markAuthExpired,
    markAuthKicked,
    loginAccount,
    logoutAccount,
    kickRemoteDevice,
    removeOfflineBoundDevice,
  } = useAuthController({
    signalingConnected,
    signalingUrl: settings.signalingUrl,
    signalingRef,
    settingsRef,
    updateSettings,
    setOfflineBoundPeers,
    pushToast,
  })
  authFsmHandlersRef.current = { markAuthExpired, markAuthKicked }

  const subscribeRemoteTermOutput = useCallback(
    (cb: (payload: { termId: string; data: string }) => void) => {
      remoteTermListenersRef.current.add(cb)
      return () => {
        remoteTermListenersRef.current.delete(cb)
      }
    },
    []
  )

  const subscribeRemoteTermExit = useCallback(
    (cb: (payload: { termId: string; code: number }) => void) => {
      remoteTermExitListenersRef.current.add(cb)
      return () => {
        remoteTermExitListenersRef.current.delete(cb)
      }
    },
    []
  )

  const subscribeRemoteChromeFrame = useCallback(
    (
      cb: (payload: {
        targetId: string
        data: string
        width: number
        height: number
        ts: number
        frameSeq?: number
        droppedFrames?: number
        windowSize?: number
        inFlight?: number
        ackRttMs?: number
      }) => void
    ) => {
      remoteChromeFrameListenersRef.current.add(cb)
      return () => {
        remoteChromeFrameListenersRef.current.delete(cb)
      }
    },
    []
  )

  const subscribeRemoteChromeState = useCallback(
    (cb: (payload: { targetId: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loadError?: string | null }) => void) => {
      remoteChromeStateListenersRef.current.add(cb)
      return () => {
        remoteChromeStateListenersRef.current.delete(cb)
      }
    },
    []
  )

  const subscribeRemoteChromeStopped = useCallback(
    (cb: (payload: { reason?: string; code?: number }) => void) => {
      remoteChromeStoppedListenersRef.current.add(cb)
      return () => {
        remoteChromeStoppedListenersRef.current.delete(cb)
      }
    },
    []
  )

  const sendControlInput = useCallback((payload: Record<string, unknown>) => {
    if (activeSession?.isLoopback && window.easyRemoteNative) {
      window.easyRemoteNative.injectInput(payload)
      return
    }
    rtcRef.current?.sendControl(payload)
  }, [activeSession?.isLoopback])

  const requestRemoteRpc = useCallback(
    async <T = any,>(toClientId: string, action: string, payload: Record<string, any> = {}): Promise<T> => {
      const rtc = rtcRef.current
      if (rtc && toClientId === activeSessionRef.current?.remoteClientId) {
        const ch = action.startsWith('fs:')
          ? STREAMER_CHANNELS.BINARY
          : action.startsWith('term:')
            ? STREAMER_CHANNELS.TEXT
            : null
        if (ch && rtc.isChannelOpen(ch)) {
          try {
            return await rtc.requestChannelRpc<T>(ch, action, payload)
          } catch {
            // transparent signaling fallback
          }
        }
      }
      if (!signalingRef.current) throw new Error('信令客户端未就绪')
      return signalingRef.current.requestRpc<T>(toClientId, action, payload)
    },
    []
  )

  const refreshDeviceSnapshot = useCallback(
    async (deviceId: string): Promise<string | null> => {
      const target = devicesRef.current.find((d) => d.id === deviceId)
      if (!target) return null
      if (target.isLocal) {
        try {
          const res = await window.easyRemoteNative?.captureDisplayFrame?.({
            maxEdge: 720,
            quality: 72,
          })
          if (res?.ok && res.dataUrl) {
            setDeviceSnapshots((prev) =>
              prev[target.id] === res.dataUrl ? prev : { ...prev, [target.id]: res.dataUrl! }
            )
            return res.dataUrl
          }
        } catch {
          // ignore local snapshot capture failure
        }
        return null
      }
      if (
        target.isLivePeer &&
        target.clientId &&
        target.status === 'online' &&
        target.isSameAccount &&
        target.allowSameAccountControl !== false
      ) {
        try {
          const res = await requestRemoteRpc<{ ok?: boolean; dataUrl?: string }>(
            target.clientId,
            RPC_ACTIONS.SYSTEM_SNAPSHOT,
            { maxEdge: 640, quality: 68 }
          )
          if (res?.ok && res.dataUrl) {
            setDeviceSnapshots((prev) =>
              prev[target.id] === res.dataUrl ? prev : { ...prev, [target.id]: res.dataUrl! }
            )
            return res.dataUrl
          }
        } catch {
          // graceful fallback to rendered OS snapshot silhouette
        }
      }
      return null
    },
    [requestRemoteRpc]
  )

  const scanDevicePorts = useCallback(
    async (deviceId: string, opts: { forceRefresh?: boolean } = {}) => {
      const target = devices.find((d) => d.id === deviceId)
      if (!target) {
        return { ok: false, services: [] as ScannedPortService[], error: 'device_not_found' }
      }
      if (target.isLocal && window.easyRemoteNative?.portScan) {
        return window.easyRemoteNative.portScan(opts)
      }
      if (target.isLivePeer && target.clientId) {
        try {
          return await requestRemoteRpc<{
            ok: boolean
            platform?: string
            scannedAt?: number
            cached?: boolean
            services: ScannedPortService[]
            error?: string
          }>(target.clientId, 'port:scan', opts)
        } catch (err: any) {
          return {
            ok: false,
            services: [] as ScannedPortService[],
            error: err?.message || '远端端口扫描超时',
          }
        }
      }
      return {
        ok: false,
        services: [] as ScannedPortService[],
        error: '目标设备当前离线或不支持端口扫描',
      }
    },
    [devices, requestRemoteRpc]
  )

  const startLocalLoopbackStream = useCallback(async () => {
    const localDev = devices.find((d) => d.isLocal) ?? devices[0]
    const sessionId = `loop_${Date.now()}`
    closeSessionFsm('loopback_restart')
    transitionSessionFsm(REMOTE_SESSION_STATES.HANDSHAKING, { sessionId, loopback: true })
    setConnectStage('ice_stun')
    setConnectStartedAt(Date.now())
    setLiveStats(null)
    setLiveMediaStream(null)
    setConnectionState('connecting')
    setActiveSession({
      sessionId,
      deviceId: localDev.id,
      isRealStream: true,
      isLoopback: true,
      deviceName: `${localDev.name} (实时串流自测)`,
      deviceOs: localDev.os,
      mode: 'control',
      minimized: false,
      fullscreen: true,
      toolbarExpanded: true,
      quality: 'hd',
      fps: 60,
      resolutionMode: 'controlled',
      customResolution: localDev.monitors[0]?.resolution || '',
      colorMode: 'normal',
      hdrEnabled: false,
      mouseMode: 'smart',
      gameMouseMode: false,
      windowMode: 'fill',
      smallWindowOpacity: 88,
      highSpeedTransit: false,
      activeMonitorId: localDev.monitors[0]?.id ?? 'm1',
      privacyMode: 'off',
      screensaverPreset: 'preset-brand',
      remoteMute: false,
      autoLockOnDisconnect: false,
      playRemoteAudio: false,
      volume: 75,
      micEnabled: false,
      clipboardSync: true,
      gamepadEnabled: false,
      hideFloatingBallInFullscreen: false,
      toolbarHidden: false,
      showNetworkHud: true,
      gameMouseSpeed: 1,
      customBitrateEnabled: false,
      customBitrateMbps: 16,
      smallWindowTopMost: false,
      connectedAt: Date.now(),
    })
    try {
      await window.easyRemoteNative?.setWindowContentProtection?.(true).catch(() => {})
      await rtcRef.current?.startLocalLoopback()
      pushToast('success', 'WebRTC 本机实时采集与编码通道已打通')
    } catch (err: any) {
      await window.easyRemoteNative?.setWindowContentProtection?.(false).catch(() => {})
      closeSessionFsm('loopback_failed')
      setActiveSession(null)
      pushToast('warning', `未开始屏幕采集：${err?.message || '已取消授权'}`)
    }
  }, [closeSessionFsm, devices, pushToast, transitionSessionFsm])

  const startSession = useCallback(
    (
      device: Device,
      options?: { mode?: 'control' | 'view'; launchAppId?: string; launchAppName?: string; isPartnerAssist?: boolean }
    ) => {
      if (!device.isLivePeer || !device.clientId || !signalingRef.current?.connected) {
        pushToast('warning', '目标设备当前离线或未连接同一信令节点，无法建立真实远控会话')
        return
      }
      const mode = options?.mode ?? 'control'
      const sessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      closeSessionFsm('start_session')
      transitionSessionFsm(REMOTE_SESSION_STATES.REQUESTING, { sessionId, clientId: device.clientId })
      setConnectStage('signaling')
      setConnectStartedAt(Date.now())
      setLiveMediaStream(null)
      setLiveStats(null)
      setConnectionState('connecting')
      setRemoteControlUntrusted(false)
      setRemoteCaptureUntrusted(false)
      setRemoteDisplayModes([])

      pendingControllerSessionRef.current = { sessionId, remoteClientId: device.clientId }
      signalingRef.current.send({
        type: 'session:request',
        sessionId,
        targetClientId: device.clientId,
        mode,
        requireCode: false,
      })
      if (device.capabilities?.inputInjection) {
        signalingRef.current
          .requestRpc<{ ok?: boolean; modes?: NativeDisplayMode[] }>(
            device.clientId,
            'system:list_display_modes'
          )
          .then((res) => {
            if (res?.modes && res.modes.length > 0) {
              setRemoteDisplayModes(res.modes)
            }
          })
          .catch(() => {})
      }

      setActiveSession({
        sessionId,
        deviceId: device.id,
        remoteClientId: device.clientId,
        isRealStream: true,
        deviceName: device.name,
        deviceOs: device.os,
        isPartnerAssist: options?.isPartnerAssist,
        mode,
        minimized: false,
        fullscreen: true,
        toolbarExpanded: true,
        quality: 'hd',
        fps: 60,
        resolutionMode: 'controlled',
        customResolution: device.monitors[0]?.resolution || '',
        colorMode: 'normal',
        hdrEnabled: false,
        mouseMode: 'smart',
        gameMouseMode: false,
        windowMode: 'fill',
        smallWindowOpacity: 88,
        highSpeedTransit: false,
        activeMonitorId: device.monitors[0]?.id ?? 'm1',
        privacyMode: settings.defaultPrivacyMode,
        screensaverPreset: 'preset-brand',
        remoteMute: settings.defaultPrivacyMode !== 'off',
        autoLockOnDisconnect: settings.defaultAutoLock,
        playRemoteAudio: true,
        volume: 75,
        micEnabled: false,
        clipboardSync: true,
        gamepadEnabled: false,
        hideFloatingBallInFullscreen: false,
        toolbarHidden: false,
        showNetworkHud: true,
        gameMouseSpeed: 1,
        customBitrateEnabled: false,
        customBitrateMbps: 16,
        smallWindowTopMost: false,
        launchAppId: options?.launchAppId,
        launchAppName: options?.launchAppName,
        connectedAt: Date.now(),
      })

      // Hydrate device_preferences from ~/.easyremote/device_preferences.json
      const prefKey = device.codeId.replace(/\s+/g, '')
      window.easyRemoteNative?.getDevicePrefs?.(prefKey).then((res) => {
        if (res?.ok && res.preferences) {
          setActiveSession((prev) =>
            prev && prev.sessionId === sessionId ? { ...prev, ...res.preferences } : prev
          )
        }
      }).catch(() => {})
    },
    [pushToast, settings.defaultAutoLock, settings.defaultPrivacyMode]
  )

  const connectByAssistCode = useCallback(
    (codeId: string, assistCode: string, remark?: string) => {
      const cleanId = codeId.replace(/\s+/g, '')
      const formatted = cleanId.replace(/(\d{3})(?=\d)/g, '$1 ')
      const localAccountId = settingsRef.current.account?.loggedIn
        ? settingsRef.current.account.accountId
        : ''
      if (!signalingRef.current?.connected) {
        pushToast('error', '当前未连接信令服务器，无法发起远程协助')
        return false
      }
      const peerMatch = livePeers.find((p) => p.codeId.replace(/\s+/g, '') === cleanId)
      if (!peerMatch || !peerMatch.clientId) {
        pushToast('error', `未在当前信令节点找到在线设备 ${formatted}，请确认对方在线且接入同一信令节点`)
        return false
      }
      const isSameAccount = Boolean(
        localAccountId && peerMatch.accountId && peerMatch.accountId === localAccountId
      )
      if (!isSameAccount && !assistCode.trim()) {
        pushToast('warning', '跨账号远程协助请输入对方显示的 6 位设备验证码')
        return false
      }
      const sessionId = `assist_${Date.now()}`
      closeSessionFsm('connect_assist_code')
      transitionSessionFsm(REMOTE_SESSION_STATES.REQUESTING, { sessionId, clientId: peerMatch.clientId })
      setConnectStage('signaling')
      setConnectStartedAt(Date.now())
      pendingControllerSessionRef.current = { sessionId, remoteClientId: peerMatch.clientId }
      setLiveMediaStream(null)
      setLiveStats(null)
      setConnectionState('connecting')
      signalingRef.current.send({
        type: 'session:request',
        sessionId,
        targetClientId: peerMatch.clientId,
        targetCodeId: cleanId,
        assistCode: assistCode.trim(),
        mode: 'control',
        requireCode: !isSameAccount,
      })
      setFavorites((prev) =>
        prev.map((f) =>
          f.deviceId.replace(/\s+/g, '') === cleanId
            ? { ...f, os: peerMatch.os || f.os, online: true, lastConnected: '刚刚' }
            : f
        )
      )
      setActiveSession({
        sessionId,
        deviceId: `live-${peerMatch.clientId}`,
        remoteClientId: peerMatch.clientId,
        isRealStream: true,
        deviceName: remark || peerMatch.name,
        deviceOs: peerMatch.os || 'macos',
        isPartnerAssist: !isSameAccount,
        mode: 'control',
        minimized: false,
        fullscreen: true,
        toolbarExpanded: true,
        quality: 'hd',
        fps: 60,
        resolutionMode: 'controlled',
        customResolution: peerMatch.monitors?.[0]?.resolution || '',
        colorMode: 'normal',
        hdrEnabled: false,
        mouseMode: 'smart',
        gameMouseMode: false,
        windowMode: 'fill',
        smallWindowOpacity: 88,
        highSpeedTransit: false,
        activeMonitorId: peerMatch.monitors?.[0]?.id ?? 'm1',
        privacyMode: 'off',
        screensaverPreset: 'preset-brand',
        remoteMute: false,
        autoLockOnDisconnect: false,
        playRemoteAudio: true,
        volume: 75,
        micEnabled: false,
        clipboardSync: true,
        gamepadEnabled: false,
        hideFloatingBallInFullscreen: false,
        toolbarHidden: false,
        showNetworkHud: true,
        gameMouseSpeed: 1,
        customBitrateEnabled: false,
        customBitrateMbps: 16,
        smallWindowTopMost: false,
        connectedAt: Date.now(),
      })
      return true
    },
    [livePeers, pushToast]
  )

  const updateSession = useCallback((patch: Partial<RemoteSessionConfig>) => {
    setActiveSession((prev) => {
      if (!prev) return null
      const next = { ...prev, ...patch }
      const prefPatch: Record<string, any> = {}
      for (const k of [
        'quality',
        'fps',
        'resolutionMode',
        'customResolution',
        'colorMode',
        'hdrEnabled',
        'mouseMode',
        'highSpeedTransit',
        'privacyMode',
        'remoteMute',
        'autoLockOnDisconnect',
      ] as const) {
        if (k in patch) prefPatch[k] = next[k]
      }
      if (Object.keys(prefPatch).length > 0 && window.easyRemoteNative?.setDevicePrefs) {
        const cleanKey = prev.deviceId.replace(/^live-/, '')
        window.easyRemoteNative.setDevicePrefs(cleanKey, prefPatch).catch(() => {})
      }
      return next
    })
  }, [])

  const switchTransportMode = useCallback(
    (highSpeedTransit: boolean) => {
      transitionSessionFsm(
        highSpeedTransit
          ? REMOTE_SESSION_STATES.STREAMING_TURN
          : REMOTE_SESSION_STATES.STREAMING_P2P,
        { manualSwitch: true }
      )
      updateSession({
        highSpeedTransit,
        transportPath: highSpeedTransit ? 'relay-turn' : 'p2p-lan',
      })
      if (highSpeedTransit && activeSession?.remoteClientId) {
        rtcRef.current
          ?.startAsController(activeSession.sessionId, activeSession.remoteClientId, {
            highSpeedTransit: true,
            localAbilityMap: localAbilityMapRef.current || undefined,
          })
          .catch(() => {
            rtcRef.current?.switchToRelay('controller')
          })
        pushToast('success', '正在切换至 TURN 高速中继（60fps H.264，不可达时自动降级 WS TCP）')
      } else if (!highSpeedTransit && activeSession?.remoteClientId) {
        rtcRef.current
          ?.startAsController(activeSession.sessionId, activeSession.remoteClientId, {
            highSpeedTransit: false,
            localAbilityMap: localAbilityMapRef.current || undefined,
          })
          .catch(() => {})
        pushToast('info', '正在切换回纯 P2P 直连模式（零中继流量）...')
      }
    },
    [activeSession?.remoteClientId, activeSession?.sessionId, pushToast, transitionSessionFsm, updateSession]
  )

  const reconnectActiveSession = useCallback(() => {
    const sess = activeSessionRef.current
    if (!sess) return
    if (sess.isRealStream && sess.remoteClientId && signalingRef.current?.connected) {
      const nextSessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      transitionSessionFsm(REMOTE_SESSION_STATES.RECONNECTING, { reason: 'manual_reconnect' })
      transitionSessionFsm(REMOTE_SESSION_STATES.REQUESTING, { sessionId: nextSessionId })
      setConnectStage('signaling')
      setConnectStartedAt(Date.now())
      pendingControllerSessionRef.current = {
        sessionId: nextSessionId,
        remoteClientId: sess.remoteClientId,
      }
      rtcRef.current?.cleanup()
      setLiveMediaStream(null)
      setRelayFrame(null)
      setLiveStats(null)
      setConnectionState('connecting')
      setActiveSession((prev) => (prev ? { ...prev, sessionId: nextSessionId } : null))
      signalingRef.current.send({
        type: 'session:request',
        sessionId: nextSessionId,
        targetClientId: sess.remoteClientId,
        mode: sess.mode,
        requireCode: Boolean(sess.isPartnerAssist),
      })
      pushToast('info', '正在重新建立加密远控连接...')
    } else {
      pushToast('warning', '当前信令未就绪，请检查网络连接后重试')
    }
  }, [pushToast])

  const toggleHostPrivacyScreen = useCallback(
    (mode: RemoteSessionConfig['privacyMode'], screensaverPreset?: string, customWallpaper?: string) => {
      const resolvedWallpaper =
        customWallpaper !== undefined ? customWallpaper : settingsRef.current.customPrivacyWallpaper || ''
      updateSession({ privacyMode: mode, ...(screensaverPreset ? { screensaverPreset } : {}) })
      if (activeSession?.remoteClientId) {
        signalingRef.current
          ?.requestRpc(activeSession.remoteClientId, 'system:privacy_screen', {
            mode,
            screensaverPreset: screensaverPreset || activeSession.screensaverPreset,
            customWallpaper: resolvedWallpaper,
          })
          .catch(() => {})
      } else if (activeSession?.isLoopback) {
        window.easyRemoteNative
          ?.setPrivacyScreen?.({ mode, screensaverPreset, customWallpaper: resolvedWallpaper })
          .catch(() => {})
      }
    },
    [activeSession?.isLoopback, activeSession?.remoteClientId, activeSession?.screensaverPreset, updateSession]
  )

  const toggleHostMute = useCallback(
    (muted: boolean) => {
      updateSession({ remoteMute: muted })
      if (activeSession?.remoteClientId) {
        signalingRef.current
          ?.requestRpc(activeSession.remoteClientId, 'system:mute', { muted })
          .catch(() => {})
      } else if (activeSession?.isLoopback) {
        window.easyRemoteNative?.setSystemMute?.(muted).catch(() => {})
      }
    },
    [activeSession?.isLoopback, activeSession?.remoteClientId, updateSession]
  )

  const createRemoteVirtualDisplay = useCallback(
    async (opts: { width?: number; height?: number; refreshRate?: number } = {}) => {
      if (activeSession?.remoteClientId) {
        return signalingRef.current!.requestRpc(
          activeSession.remoteClientId,
          'system:create_virtual_display',
          { width: opts.width || 1920, height: opts.height || 1080, refreshRate: opts.refreshRate || 60 }
        )
      }
      if (window.easyRemoteNative?.createVirtualDisplay) {
        return window.easyRemoteNative.createVirtualDisplay({
          width: opts.width || 1920,
          height: opts.height || 1080,
          refreshRate: opts.refreshRate || 60,
        })
      }
      return { ok: false, error: '当前环境不支持创建系统虚拟屏' }
    },
    [activeSession?.remoteClientId]
  )

  const removeRemoteVirtualDisplay = useCallback(
    async (displayId?: number) => {
      if (activeSession?.remoteClientId) {
        return signalingRef.current!.requestRpc(
          activeSession.remoteClientId,
          'system:remove_virtual_display',
          { displayId }
        )
      }
      if (window.easyRemoteNative?.removeVirtualDisplay) {
        return window.easyRemoteNative.removeVirtualDisplay(displayId)
      }
      return { ok: false }
    },
    [activeSession?.remoteClientId]
  )

  const sendTransferTaskControl = useCallback((action: 'update' | 'upsert', task: TransferTask) => {
    setTransferTasks((prev) => {
      const exists = prev.some((t) => t.id === task.id)
      if (exists || action === 'update') {
        return prev.map((t) => {
          if (t.id !== task.id) return t
          if (task.status && task.status !== t.status && !canTransitionTransferStatus(t.status, task.status)) {
            return { ...t, ...task, status: t.status }
          }
          return { ...t, ...task }
        })
      }
      return [task, ...prev]
    })
  }, [])

  const toggleNativeMediaEngine = useCallback(
    async (
      enabled: boolean,
      codec: 'h264' | 'hevc' = activeSessionRef.current?.nativeCodec || 'h264',
      opts?: { colorMode?: 'normal' | 'trueColor'; hdrEnabled?: boolean }
    ) => {
      const sess = activeSessionRef.current
      if (!sess?.remoteClientId) {
        pushToast('warning', '当前会话未连接真实被控端，无法切换原生引擎')
        return
      }
      if (enabled) {
        const resMode = sess.resolutionMode ?? 'controlled'
        const followHost = resMode === 'controlled'
        const phys = getPhysicalCaptureSize(3840, 2160)
        const [wStr, hStr] = (sess.customResolution || '').split(/[×x]/)
        const targetW =
          followHost
            ? undefined
            : resMode === 'controller'
              ? phys.width
              : Number(wStr) || undefined
        const targetH =
          followHost
            ? undefined
            : resMode === 'controller'
              ? phys.height
              : Number(hStr) || undefined
        const targetMbps =
          sess.customBitrateMbps ||
          (sess.quality === 'original' ? 50 : sess.quality === 'speed' ? 4 : 16)
        const colorMode = opts?.colorMode ?? sess.colorMode
        const hdr = opts?.hdrEnabled ?? sess.hdrEnabled
        const direct = openDirectMediaTransport(sess.sessionId)
        const res = await requestRemoteRpc<{ ok?: boolean; error?: string }>(
          sess.remoteClientId,
          'system:start_native_media',
          {
            codec: hdr || colorMode === 'trueColor' ? 'hevc' : codec,
            fps: sess.fps || 60,
            followHost,
            width: targetW,
            height: targetH,
            bitrate: Math.round(targetMbps * 1_000_000),
            colorMode,
            hdr,
            directMediaWsUrl: direct?.hostWsUrl,
          }
        )
        if (res?.ok) {
          updateSession({
            nativeEngineEnabled: true,
            nativeCodec: hdr || colorMode === 'trueColor' ? 'hevc' : codec,
            nativeDirectMedia: Boolean(direct?.hostWsUrl),
            transportPath: 'native-hw',
          })
          pushToast(
            'success',
            `已启用被控端原生引擎 (${hdr ? 'HEVC 10-bit HDR' : colorMode === 'trueColor' ? 'HEVC 4:4:4 真彩' : codec.toUpperCase()}${direct?.hostWsUrl ? ' · 二进制直连' : ''})`
          )
        } else {
          closeDirectMediaTransport()
          pushToast('error', `原生引擎启动失败：${res?.error || '未知错误'}`)
        }
      } else {
        closeDirectMediaTransport()
        await requestRemoteRpc(sess.remoteClientId, 'system:stop_native_media', {}).catch(() => {})
        updateSession({
          nativeEngineEnabled: false,
          nativeDirectMedia: false,
          transportPath: sess.highSpeedTransit ? 'relay-tcp' : 'p2p-lan',
        })
        pushToast('info', '已切回标准 WebRTC 流媒体通道')
      }
    },
    [closeDirectMediaTransport, openDirectMediaTransport, pushToast, requestRemoteRpc, updateSession]
  )

  const toggleControllerMic = useCallback(
    async (enabled: boolean) => {
      updateSession({ micEnabled: enabled })
      if (enabled) {
        try {
          await rtcRef.current?.startControllerMicCapture()
          pushToast('success', '已开启远程语音麦克风，语音将实时传送至被控端')
        } catch (err: any) {
          updateSession({ micEnabled: false })
          pushToast('error', `无法开启麦克风：${err?.message || '缺少麦克风权限'}`)
        }
      } else {
        rtcRef.current?.stopControllerMicCapture()
        pushToast('info', '已关闭远程语音麦克风')
      }
    },
    [pushToast, updateSession]
  )

  const reconfigureRemoteStream = useCallback(
    async (opts: {
      width?: number
      height?: number
      fps?: number
      maxBitrateMbps?: number
      quality?: VideoQuality
      followHost?: boolean
      switchHostDisplay?: boolean
    }) => {
      if (activeSession?.isLoopback) {
        await rtcRef.current?.applyHostStreamConstraints(opts)
        pushToast('success', '已更新本机自环采集串流参数')
        return
      }
      if (activeSession?.remoteClientId) {
        rtcRef.current?.sendControl({
          type: 'stream:reconfigure',
          ...opts,
        })
        if (activeSession.nativeEngineEnabled) {
          const bitrate = opts.maxBitrateMbps ? Math.round(opts.maxBitrateMbps * 1_000_000) : undefined
          // Live hot bitrate/FPS update without restarting capture session
          if (!opts.width && !opts.height && !opts.followHost && !opts.switchHostDisplay && (bitrate || opts.fps)) {
            const reconf = await requestRemoteRpc<{ ok?: boolean }>(
              activeSession.remoteClientId,
              'system:reconfigure_native_media',
              { bitrate, fps: opts.fps }
            ).catch(() => null)
            if (reconf?.ok) {
              pushToast('success', '已实时热更新原生硬编目标码率/帧率')
              return
            }
          }
          const resMode = activeSession.resolutionMode ?? 'controlled'
          const followHost = Boolean(opts.followHost || (!opts.width && !opts.height && resMode === 'controlled'))
          const phys = getPhysicalCaptureSize(3840, 2160)
          const [wStr, hStr] = (activeSession.customResolution || '').split(/[×x]/)
          const targetW =
            followHost
              ? undefined
              : opts.width || (resMode === 'controller' ? phys.width : Number(wStr) || undefined)
          const targetH =
            followHost
              ? undefined
              : opts.height || (resMode === 'controller' ? phys.height : Number(hStr) || undefined)
          const targetMbps =
            opts.maxBitrateMbps ||
            activeSession.customBitrateMbps ||
            (activeSession.quality === 'original' ? 50 : activeSession.quality === 'speed' ? 4 : 16)
          const direct = openDirectMediaTransport(activeSession.sessionId)
          await requestRemoteRpc(activeSession.remoteClientId, 'system:start_native_media', {
            codec: activeSession.hdrEnabled || activeSession.colorMode === 'trueColor' ? 'hevc' : activeSession.nativeCodec || 'h264',
            fps: opts.fps || activeSession.fps || 60,
            followHost,
            width: targetW,
            height: targetH,
            bitrate: Math.round(targetMbps * 1_000_000),
            colorMode: activeSession.colorMode || 'normal',
            hdr: Boolean(activeSession.hdrEnabled),
            directMediaWsUrl: direct?.hostWsUrl,
          })
            .then((nm: any) => {
              if (nm?.ok) {
                updateSession({ nativeDirectMedia: Boolean(direct?.hostWsUrl) })
              } else {
                closeDirectMediaTransport()
              }
            })
            .catch(() => {
              closeDirectMediaTransport()
            })
        }
        pushToast('info', '已向被控端下发分辨率/画质重配指令')
      }
    },
    [
      activeSession?.colorMode,
      activeSession?.customBitrateMbps,
      activeSession?.customResolution,
      activeSession?.fps,
      activeSession?.hdrEnabled,
      activeSession?.isLoopback,
      activeSession?.nativeCodec,
      activeSession?.nativeEngineEnabled,
      activeSession?.remoteClientId,
      activeSession?.resolutionMode,
      activeSession?.sessionId,
      closeDirectMediaTransport,
      openDirectMediaTransport,
      pushToast,
      requestRemoteRpc,
      updateSession,
    ]
  )

  const requestRemoteOpenAccessibility = useCallback(async () => {
    if (activeSession?.isLoopback && window.easyRemoteNative) {
      await window.easyRemoteNative.injectInput({ type: 'prompt_accessibility' })
      await window.easyRemoteNative.openAccessibilitySettings()
      return
    }
    if (activeSession?.remoteClientId) {
      try {
        await signalingRef.current?.requestRpc(
          activeSession.remoteClientId,
          'system:open_accessibility'
        )
        pushToast('info', '已在被控端弹出辅助功能权限设置，请在被控端勾选 Electron 后立即生效')
      } catch (err: any) {
        pushToast('error', `无法在被控端打开权限设置：${err?.message || '未知错误'}`)
      }
    }
  }, [activeSession?.isLoopback, activeSession?.remoteClientId, pushToast])

  const requestRemoteOpenScreenRecording = useCallback(async () => {
    if (activeSession?.isLoopback && window.easyRemoteNative) {
      await window.easyRemoteNative.openScreenRecordingSettings()
      return
    }
    if (activeSession?.remoteClientId) {
      try {
        await signalingRef.current?.requestRpc(
          activeSession.remoteClientId,
          'system:open_screen_recording'
        )
        pushToast('info', '已在被控端打开「录屏与系统录音」系统设置，勾选后重启被控端即可看到完整桌面')
      } catch (err: any) {
        pushToast('error', `无法在被控端打开录屏设置：${err?.message || '未知错误'}`)
      }
    }
  }, [activeSession?.isLoopback, activeSession?.remoteClientId, pushToast])

  const closeSession = useCallback(() => {
    closeSessionFsm('user_close')
    window.easyRemoteNative?.setWindowContentProtection?.(false).catch(() => {})
    setRemoteCaptureUntrusted(false)
    setRemoteControlUntrusted(false)
    setRemoteCursor(null)
    setActiveSession((prev) => {
      if (prev?.remoteClientId) {
        if (activeVirtualDisplayIdRef.current !== null) {
          const vId = activeVirtualDisplayIdRef.current
          activeVirtualDisplayIdRef.current = null
          signalingRef.current
            ?.requestRpc(prev.remoteClientId, 'system:remove_virtual_display', { displayId: vId })
            .catch(() => {})
        }
        if (prev.privacyMode !== 'off') {
          signalingRef.current
            ?.requestRpc(prev.remoteClientId, 'system:privacy_screen', { mode: 'off' })
            .catch(() => {})
        }
        if (prev.remoteMute) {
          signalingRef.current
            ?.requestRpc(prev.remoteClientId, 'system:mute', { muted: false })
            .catch(() => {})
        }
        if (prev.autoLockOnDisconnect) {
          rtcRef.current?.sendControl({ type: 'SimpleAction.lockScreen' })
        }
        signalingRef.current?.send({
          type: 'session:close',
          toClientId: prev.remoteClientId,
          sessionId: prev.sessionId,
          lockHost: Boolean(prev.autoLockOnDisconnect),
        })
      }
      closeDirectMediaTransport()
      rtcRef.current?.cleanup()
      setLiveMediaStream(null)
      setRelayFrame(null)
      setLiveStats(null)
      if (prev?.autoLockOnDisconnect) {
        pushToast('info', `已断开「${prev.deviceName}」，被控端已自动锁屏`)
      } else if (prev) {
        pushToast('info', `已断开与「${prev.deviceName}」的远程连接`)
      }
      return null
    })
  }, [closeDirectMediaTransport, pushToast])

  const minimizeSession = useCallback(() => {
    setActiveSession((prev) => (prev ? { ...prev, minimized: true } : null))
  }, [])

  const restoreSession = useCallback(() => {
    setActiveSession((prev) => (prev ? { ...prev, minimized: false } : null))
  }, [])

  const renameDevice = useCallback(
    (deviceId: string, newName: string) => {
      const trimmed = newName.trim()
      if (!trimmed) return
      setStaticDevices((prev) => prev.map((d) => (d.id === deviceId ? { ...d, name: trimmed } : d)))
      pushToast('success', '保存更改成功')
    },
    [pushToast]
  )

  const deleteDevice = useCallback(
    async (deviceId: string) => {
      const target = devices.find((d) => d.id === deviceId)
      if (target?.isOfflineHistory && target.clientId && settingsRef.current.account?.accountId) {
        await removeOfflineBoundDevice(target.clientId).catch(() => {})
      }
      setStaticDevices((prev) => {
        const next = prev.filter((d) => d.id !== deviceId)
        if (selectedDeviceId === deviceId && next[0]) {
          setSelectedDeviceId(next[0].id)
        }
        return next
      })
      pushToast('success', '设备记录已删除')
    },
    [devices, pushToast, selectedDeviceId]
  )

  const wakeOnLanDevice = useCallback(
    async (deviceId: string) => {
      if (wakingDeviceIds.includes(deviceId)) return
      const dev = devices.find((d) => d.id === deviceId)
      if (!dev?.macAddress) {
        pushToast('warning', '该离线设备尚未记录网卡 MAC 地址，无法发送 Wake-on-LAN 魔术包')
        return
      }
      setWakingDeviceIds((prev) => [...prev, deviceId])
      pushToast('info', `正在向 ${dev.macAddress} 广播局域网 WOL 唤醒魔术包...`)
      try {
        if (window.easyRemoteNative?.sendWol) {
          await window.easyRemoteNative.sendWol(dev.macAddress, '255.255.255.255')
        }
        const httpBase = signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
        await apiWakeOnLanDevice(
          { baseUrl: httpBase, signalingToken: settingsRef.current.signalingToken },
          { macAddress: dev.macAddress }
        ).catch(() => {})
        pushToast('success', `WOL 魔术包已发送至 ${dev.name}，等待其开机上线...`)
      } catch (err: any) {
        pushToast('error', `唤醒发送失败：${err?.message || '网络错误'}`)
      } finally {
        setTimeout(() => {
          setWakingDeviceIds((prev) => prev.filter((id) => id !== deviceId))
        }, 2200)
      }
    },
    [devices, pushToast, wakingDeviceIds]
  )

  const takeoverDevice = useCallback(
    (deviceId: string) => {
      const liveTarget = devices.find((d) => d.id === deviceId && d.isLivePeer)
      if (liveTarget) {
        pushToast('success', `正在直接全屏接管「${liveTarget.name}」`)
        startSession(liveTarget, { mode: 'control' })
        return
      }
      let taken: Device | undefined
      setStaticDevices((prev) =>
        prev.map((d) => {
          if (d.id === deviceId) {
            taken = { ...d, status: 'online', controlledBy: undefined, controlledMinutes: undefined }
            return taken
          }
          return d
        })
      )
      pushToast('success', '已成功接管该设备的远程控制权')
      if (taken) {
        startSession(taken, { mode: 'control' })
      }
    },
    [devices, pushToast, startSession]
  )

  const restartOrShutdownDevice = useCallback(
    async (deviceId: string, action: 'restart' | 'shutdown') => {
      const target = devices.find((d) => d.id === deviceId)
      const label = action === 'restart' ? '重启' : '关机'
      if (target?.isLivePeer && target.clientId) {
        try {
          const res = await requestRemoteRpc<{ ok?: boolean; error?: string }>(
            target.clientId,
            'system:power_action',
            { action }
          )
          if (res?.ok) {
            pushToast('success', `已向「${target.name}」下发系统${label}指令`)
          } else {
            pushToast('error', `远端${label}失败：${res?.error || '需要系统管理员授权'}`)
          }
        } catch (err: any) {
          pushToast('error', `远端${label}指令下发失败：${err?.message || '对端不可达'}`)
        }
        return
      }
      pushToast('warning', '仅支持对在线远程主机下发真实电源指令')
    },
    [devices, pushToast, requestRemoteRpc]
  )

  const togglePinQuickApp = useCallback(
    (deviceId: string, appId: string) => {
      let pinnedNow = false
      setStaticDevices((prev) =>
        prev.map((d) => {
          if (d.id !== deviceId) return d
          return {
            ...d,
            quickApps: d.quickApps.map((app) => {
              if (app.id !== appId) return app
              pinnedNow = !app.pinned
              return { ...app, pinned: pinnedNow }
            }),
          }
        })
      )
      pushToast('success', pinnedNow ? '置顶成功' : '取消置顶成功')
    },
    [pushToast]
  )

  const getSignalingHttpUrl = useCallback(() => {
    return signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
  }, [])

  const subscribeNativeMediaPackets = useCallback(
    (cb: (pkt: MediaPacketPayload) => void) => {
      mediaPacketListenersRef.current.add(cb)
      return () => {
        mediaPacketListenersRef.current.delete(cb)
      }
    },
    []
  )

  const sendAnnotationStroke = useCallback(
    (stroke: { color: string; width: number; points: Array<{ nx: number; ny: number }> }) => {
      if (activeSession?.isLoopback && window.easyRemoteNative?.drawOverlay) {
        window.easyRemoteNative.drawOverlay({ action: 'stroke', stroke }).catch(() => {})
        return
      }
      rtcRef.current?.sendControl({ type: 'SimpleAction.drawOverlay', action: 'stroke', stroke })
    },
    [activeSession?.isLoopback]
  )

  const clearAnnotations = useCallback(() => {
    if (activeSession?.isLoopback && window.easyRemoteNative?.drawOverlay) {
      window.easyRemoteNative.drawOverlay({ action: 'clear' }).catch(() => {})
      return
    }
    rtcRef.current?.sendControl({ type: 'SimpleAction.drawOverlay', action: 'clear' })
  }, [activeSession?.isLoopback])

  const switchRemoteDisplay = useCallback(
    (monitorIndex: number) => {
      rtcRef.current?.sendControl({ type: 'SimpleAction.selectDisplay', displayIndex: monitorIndex })
      if (activeSession?.isLoopback) {
        window.easyRemoteNative?.selectCaptureDisplay?.(monitorIndex).catch(() => {})
      }
    },
    [activeSession?.isLoopback]
  )

  const addQuickApp = useCallback(
    (deviceId: string, name: string, category: string) => {
      const palette = ['#3A7BFC', '#0B66DD', '#EA7600', '#07C160', '#5D5FEF']
      const color = palette[Math.floor(Math.random() * palette.length)]
      const newApp = {
        id: `app_${Date.now()}`,
        name: name.trim(),
        category: category.trim() || '常用应用',
        pinned: true,
        color,
        shortLabel: name.trim().slice(0, 2).toUpperCase(),
      }
      setStaticDevices((prev) =>
        prev.map((d) => (d.id === deviceId ? { ...d, quickApps: [...d.quickApps, newApp] } : d))
      )
      pushToast('success', `已添加快速启动应用「${newApp.name}」`)
    },
    [pushToast]
  )

  const addFavorite = useCallback(
    (fav: Omit<FavoriteAssistDevice, 'id' | 'online' | 'os' | 'lastConnected'>) => {
      const formattedId = fav.deviceId.replace(/\s+/g, '').replace(/(\d{3})(?=\d)/g, '$1 ')
      if (favorites.some((f) => f.deviceId.replace(/\s+/g, '') === fav.deviceId.replace(/\s+/g, ''))) {
        pushToast('warning', '该设备已收藏')
        return
      }
      if (devices.some((d) => d.codeId.replace(/\s+/g, '') === fav.deviceId.replace(/\s+/g, ''))) {
        pushToast('error', '不能收藏当前账号下的设备')
        return
      }
      const newFav: FavoriteAssistDevice = {
        id: `fav_${Date.now()}`,
        deviceId: formattedId,
        remark: fav.remark || `伙伴设备 ${formattedId.slice(0, 3)}`,
        savedCode: fav.savedCode,
        online: true,
        os: 'windows',
        lastConnected: '刚刚添加',
      }
      setFavorites((prev) => [newFav, ...prev])
      pushToast('success', '收藏成功')
    },
    [devices, favorites, pushToast]
  )

  const updateFavorite = useCallback(
    (id: string, patch: Partial<FavoriteAssistDevice>) => {
      setFavorites((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)))
      pushToast('success', '保存成功')
    },
    [pushToast]
  )

  const deleteFavorite = useCallback(
    (id: string) => {
      setFavorites((prev) => prev.filter((f) => f.id !== id))
      pushToast('success', '已删除收藏设备')
    },
    [pushToast]
  )

  const refreshLocalAssistCode = useCallback(() => {
    setLocalAssistCode(generateAssistCode())
    pushToast('info', '已刷新本机协助验证码')
  }, [pushToast])

  const {
    startWirelessSecondScreen,
    setSecondScreenScaleMode,
    stopWirelessSecondScreen,
    flipSecondScreenOrientation,
    connectSecondScreen,
    disconnectSecondScreen,
  } = useSecondScreenController({
    clientId,
    signalingToken: settings.signalingToken,
    accountToken: settings.account?.loggedIn ? settings.account.token || '' : '',
    signalingRef,
    settingsRef,
    preferredStunUrlsRef,
    secondScreenRef,
    setSecondScreen,
    secondScreenFallbackRef,
    secondScreenWatchdogRef,
    secondScreenFramesRef,
    secondScreenReconfigBusyRef,
    secondScreenPendingScreenRef,
    secondScreenRtcPeersRef,
    secondScreenRtcStreamRef,
    secondScreenRtcSignalRef,
    stopSecondScreenRtcPeersRef,
    reconfigureSecondScreenRef,
    startSecondScreenFallbackRef,
    setAccessibilityTrusted,
    pushToast,
  })

  const enqueueTransfer = useCallback(
    (
      fileName: string,
      direction: 'upload' | 'download',
      sizeBytes: number,
      targetPath: string,
      instantDone = false,
      opts?: { id?: string; isFolder?: boolean; isRealTransfer?: boolean }
    ) => {
      const id = opts?.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
      const initialStatus: TransferTask['status'] = instantDone ? 'done' : 'running'
      transferControlMapRef.current.set(id, initialStatus)
      const task: TransferTask = {
        id,
        fileName,
        direction,
        sizeBytes,
        progress: instantDone ? 100 : 0,
        speedMBps: 0,
        status: initialStatus,
        targetPath,
        isFolder: opts?.isFolder,
        isRealTransfer: opts?.isRealTransfer,
      }
      setTransferTasks((prev) => [task, ...prev])
      return id
    },
    []
  )

  const updateTransferTask = useCallback((taskId: string, patch: Partial<TransferTask>) => {
    if (patch.status) {
      const cur = transferControlMapRef.current.get(taskId)
      if (!cur || cur === patch.status || canTransitionTransferStatus(cur, patch.status)) {
        transferControlMapRef.current.set(taskId, patch.status)
      }
    }
    setTransferTasks((prev) =>
      prev.map((t) => {
        if (t.id !== taskId) return t
        if (patch.status && patch.status !== t.status && !canTransitionTransferStatus(t.status, patch.status)) {
          const { status: _ignoredStatus, ...rest } = patch
          return { ...t, ...rest }
        }
        return { ...t, ...patch }
      })
    )
  }, [])

  const pauseTransfer = useCallback((taskId: string) => {
    const cur = transferControlMapRef.current.get(taskId)
    if (!cur || canTransitionTransferStatus(cur, 'paused')) {
      transferControlMapRef.current.set(taskId, 'paused')
    }
    setTransferTasks((prev) =>
      prev.map((t) =>
        t.id === taskId && canTransitionTransferStatus(t.status, 'paused')
          ? { ...t, status: 'paused', speedMBps: 0 }
          : t
      )
    )
  }, [])

  const resumeTransfer = useCallback((taskId: string) => {
    const cur = transferControlMapRef.current.get(taskId)
    if (!cur || canTransitionTransferStatus(cur, 'running')) {
      transferControlMapRef.current.set(taskId, 'running')
    }
    setTransferTasks((prev) =>
      prev.map((t) =>
        t.id === taskId && canTransitionTransferStatus(t.status, 'running')
          ? { ...t, status: 'running' }
          : t
      )
    )
  }, [])

  const cancelTransfer = useCallback((taskId: string) => {
    const cur = transferControlMapRef.current.get(taskId)
    if (!cur || canTransitionTransferStatus(cur, 'cancelled')) {
      transferControlMapRef.current.set(taskId, 'cancelled')
    }
    setTransferTasks((prev) =>
      prev.map((t) =>
        t.id === taskId && canTransitionTransferStatus(t.status, 'cancelled')
          ? { ...t, status: 'cancelled', speedMBps: 0 }
          : t
      )
    )
  }, [])

  const getTransferStatus = useCallback((taskId: string): TransferTask['status'] => {
    return transferControlMapRef.current.get(taskId) || 'running'
  }, [])

  const clearCompletedTransfers = useCallback(() => {
    setTransferTasks((prev) => prev.filter((t) => !TRANSFER_TERMINAL_STATES.has(t.status)))
  }, [])

  const openDesktopInNewWindow = useCallback(
    async (device: Device) => {
      const sigUrl = settings.signalingUrl || signalingRef.current?.getUrl() || 'ws://127.0.0.1:9446'
      if (window.easyRemoteNative?.openDesktopWindow) {
        const res = await window.easyRemoteNative.openDesktopWindow({
          deviceId: device.id,
          clientId: device.clientId,
          name: device.name,
          ip: device.ip,
          os: device.os,
          isLocal: device.isLocal,
          signalUrl: sigUrl,
        })
        pushToast('success', res?.reused ? `已切换到「${device.name}」独立桌面窗口` : `已在独立窗口打开「${device.name}」`)
        return
      }
      const url = new URL(window.location.href)
      url.searchParams.set('window', 'desktop')
      url.searchParams.set('deviceId', device.id)
      if (device.clientId) url.searchParams.set('clientId', device.clientId)
      url.searchParams.set('name', device.name)
      url.searchParams.set('signal', sigUrl)
      window.open(url.toString(), `er_desk_${device.clientId || device.id}`, 'width=1280,height=800')
    },
    [pushToast, settings.signalingUrl]
  )

  const openPipWindow = useCallback(
    async (device: Device, opts?: { aspectRatio?: number }) => {
      const sigUrl = settings.signalingUrl || signalingRef.current?.getUrl() || 'ws://127.0.0.1:9446'
      if (window.easyRemoteNative?.openPipWindow) {
        const res = await window.easyRemoteNative.openPipWindow({
          deviceId: device.id,
          clientId: device.clientId,
          name: device.name,
          ip: device.ip,
          os: device.os,
          isLocal: device.isLocal,
          signalUrl: sigUrl,
          aspectRatio: opts?.aspectRatio,
        })
        pushToast('success', res?.reused ? `已切换到「${device.name}」置顶小窗` : `已弹出「${device.name}」OS 级置顶小窗`)
        return
      }
      const url = new URL(window.location.href)
      url.searchParams.set('window', 'desktop')
      url.searchParams.set('pip', '1')
      url.searchParams.set('deviceId', device.id)
      if (device.clientId) url.searchParams.set('clientId', device.clientId)
      url.searchParams.set('name', device.name)
      url.searchParams.set('signal', sigUrl)
      window.open(url.toString(), `er_pip_${device.clientId || device.id}`, 'width=480,height=300')
    },
    [pushToast, settings.signalingUrl]
  )

  // Standalone pop-out desktop window: auto-connect once signaling lists target peer
  useEffect(() => {
    if (!standaloneDesktop || !signalingConnected || standaloneStartedRef.current) return
    const target = devices.find(
      (d) =>
        (standaloneDesktop.clientId && d.clientId === standaloneDesktop.clientId) ||
        (standaloneDesktop.deviceId && d.id === standaloneDesktop.deviceId) ||
        (standaloneDesktop.isLocal && d.isLocal)
    )
    if (!target) return
    standaloneStartedRef.current = true
    startSession(target, { mode: 'control' })
  }, [devices, signalingConnected, standaloneDesktop, startSession])

  const startCdpTunnel = useCallback(
    async (deviceId: string, localPort = 9222, remotePort = 9229) => {
      const targetDev = devices.find((d) => d.id === deviceId)
      const targetClientId = targetDev?.clientId
      if (!targetDev || !targetClientId) {
        return { ok: false, error: '目标设备未在线' }
      }
      if (!window.easyRemoteNative?.portStartLocal) {
        return { ok: false, error: '仅桌面端支持本地 TCP CDP 隧道映射' }
      }
      const ruleId = `cdp_${deviceId}`
      try {
        localTunnelRulesRef.current.set(ruleId, {
          targetClientId,
          remoteHost: '127.0.0.1',
          remotePort,
          localPort,
        })
        const res = await window.easyRemoteNative.portStartLocal(ruleId, localPort)
        if (!res?.ok) {
          localTunnelRulesRef.current.delete(ruleId)
          return { ok: false, error: `监听本地端口 ${localPort} 失败` }
        }
        setCdpTunnels((prev) => ({
          ...prev,
          [deviceId]: { ruleId, localPort: res.localPort || localPort, remotePort, targetClientId },
        }))
        return { ok: true, localPort: res.localPort || localPort }
      } catch (err: any) {
        localTunnelRulesRef.current.delete(ruleId)
        return { ok: false, error: err?.message || `本地端口 ${localPort} 已被占用` }
      }
    },
    [devices]
  )

  const stopCdpTunnel = useCallback(async (deviceId: string) => {
    const ruleId = `cdp_${deviceId}`
    localTunnelRulesRef.current.delete(ruleId)
    for (const [cid, conn] of localTunnelConnsRef.current.entries()) {
      if (conn.ruleId === ruleId) localTunnelConnsRef.current.delete(cid)
    }
    await window.easyRemoteNative?.portStopLocal(ruleId).catch(() => {})
    setCdpTunnels((prev) => {
      const next = { ...prev }
      delete next[deviceId]
      return next
    })
    return { ok: true }
  }, [])

  const startRuleTunnel = useCallback(
    async (rule: PortMappingRule): Promise<{ ok: boolean; error?: string; code?: string }> => {
      if (isSelfLoopPortTarget(rule.remoteHost || '127.0.0.1', rule.remotePort, settingsRef.current.signalingUrl)) {
        return {
          ok: false,
          code: 'PORT_SELF_LOOP',
          error: '禁止映射 EasyRemote 信令或发现自身端口（自环保护）',
        }
      }
      if (!window.easyRemoteNative?.portStartLocal) {
        return { ok: false, error: '仅桌面端支持本地 TCP 隧道监听' }
      }
      const dev = devices.find((d) => d.id === rule.deviceId)
      const targetClientId = rule.targetClientId || dev?.clientId
      if (!targetClientId) {
        return { ok: false, error: '目标设备当前离线，无法建立端口隧道' }
      }
      try {
        localTunnelRulesRef.current.set(rule.id, {
          targetClientId,
          remoteHost: rule.remoteHost || '127.0.0.1',
          remotePort: rule.remotePort,
          localPort: rule.localPort,
        })
        const res = await window.easyRemoteNative.portStartLocal(rule.id, rule.localPort)
        if (!res?.ok) {
          localTunnelRulesRef.current.delete(rule.id)
          return { ok: false, error: `监听本地端口 ${rule.localPort} 失败` }
        }
        return { ok: true }
      } catch (err: any) {
        localTunnelRulesRef.current.delete(rule.id)
        return { ok: false, error: err?.message || `端口 ${rule.localPort} 已被占用` }
      }
    },
    [devices, isSelfLoopPortTarget]
  )

  const stopRuleTunnel = useCallback((ruleId: string) => {
    localTunnelRulesRef.current.delete(ruleId)
    for (const [cid, conn] of localTunnelConnsRef.current.entries()) {
      if (conn.ruleId === ruleId) localTunnelConnsRef.current.delete(cid)
    }
    window.easyRemoteNative?.portStopLocal(ruleId).catch(() => {})
  }, [])

  const addPortMapping = useCallback(
    async (
      rule: Omit<PortMappingRule, 'id' | 'bytesTransferred'>
    ): Promise<{ ok: boolean; ruleId?: string; localPort?: number; error?: string; code?: string }> => {
      if (isSelfLoopPortTarget(rule.remoteHost || '127.0.0.1', rule.remotePort, settingsRef.current.signalingUrl)) {
        const msg = '禁止映射 EasyRemote 信令或发现自身端口（自环保护）'
        pushToast('warning', msg)
        return { ok: false, code: 'PORT_SELF_LOOP', error: msg }
      }
      const fullRule: PortMappingRule = {
        ...rule,
        id: `pm_${Date.now()}`,
        bytesTransferred: '0 B',
      }
      if (fullRule.enabled) {
        const res = await startRuleTunnel(fullRule)
        if (!res.ok) {
          fullRule.enabled = false
          fullRule.lastErrorCode = res.code
          fullRule.lastError = res.error
          pushToast('warning', `规则已保存但未启动监听：${res.error}`)
          setPortMappings((prev) => [...prev, fullRule])
          return { ok: false, ruleId: fullRule.id, error: res.error, code: res.code }
        }
        pushToast('success', `已开启真实 TCP 隧道 127.0.0.1:${fullRule.localPort}`)
      } else {
        pushToast('success', '已添加端口映射规则')
      }
      setPortMappings((prev) => [...prev, fullRule])
      return { ok: true, ruleId: fullRule.id, localPort: fullRule.localPort }
    },
    [isSelfLoopPortTarget, pushToast, startRuleTunnel]
  )

  useEffect(() => {
    addPortMappingRef.current = addPortMapping
  }, [addPortMapping])

  const togglePortMapping = useCallback(
    async (id: string) => {
      const target = portMappings.find((r) => r.id === id)
      if (!target) return
      const nextEnabled = !target.enabled
      if (nextEnabled) {
        const res = await startRuleTunnel({ ...target, enabled: true })
        if (!res.ok) {
          pushToast('error', `端口映射开启失败：${res.error}`)
          return
        }
        pushToast('success', `已开启真实 TCP 监听 127.0.0.1:${target.localPort}`)
      } else {
        stopRuleTunnel(id)
        pushToast('info', `已关闭端口映射 127.0.0.1:${target.localPort}`)
      }
      setPortMappings((prev) =>
        prev.map((r) => (r.id === id ? { ...r, enabled: nextEnabled } : r))
      )
    },
    [portMappings, pushToast, startRuleTunnel, stopRuleTunnel]
  )

  const deletePortMapping = useCallback(
    (id: string) => {
      stopRuleTunnel(id)
      setPortMappings((prev) => prev.filter((r) => r.id !== id))
      pushToast('info', '已删除端口映射规则')
    },
    [pushToast, stopRuleTunnel]
  )

  const openSettings = useCallback((cat: SettingCategory = 'general') => {
    setSettingsCategory(cat)
    setSettingsOpen(true)
  }, [])

  const closeSettings = useCallback(() => setSettingsOpen(false), [])

  const reconnectServer = useCallback(() => {
    signalingRef.current?.disconnect()
    signalingRef.current?.setUrl(settings.signalingUrl, settings.signalingToken || '')
    pushToast('info', '正在重新连接信令服务器...')
  }, [pushToast, settings.signalingToken, settings.signalingUrl])

  const discoverLanSignaling = useCallback(
    async (opts?: { autoSwitch?: boolean; silent?: boolean }) => {
      const bridge = window.easyRemoteNative
      if (!bridge?.discoverLanSignaling) return null
      try {
        const accId = settingsRef.current.account?.loggedIn ? settingsRef.current.account.accountId : ''
        const res = await bridge.discoverLanSignaling({ accountId: accId, timeoutMs: 1500 })
        const servers = res?.ok && Array.isArray(res.servers) ? res.servers : []
        if (servers.length === 0) {
          if (!opts?.silent) {
            pushToast('info', '暂未发现局域网内运行的 EasyRemote 信令节点')
          }
          return res
        }
        const best = servers[0]
        const targetUrl = best.isLocalHost ? `ws://localhost:${best.port}` : best.url
        const targetName = best.sameAccountMatch
          ? `局域网同账号信令 (${best.hostname} · ${best.host})`
          : `局域网本地信令 (${best.hostname} · ${best.host})`

        const curNodes = settingsRef.current.backboneNodes || []
        const hasLan = curNodes.some((n) => n.id === 'node-lan')
        const nextNodes = hasLan
          ? curNodes.map((n) => (n.id === 'node-lan' ? { ...n, name: targetName, url: targetUrl } : n))
          : [{ id: 'node-lan', name: targetName, kind: 'lan' as const, url: targetUrl }, ...curNodes]

        const curUrl = String(settingsRef.current.signalingUrl || '')
        const isLanOrLocalUrl = /^ws:\/\/(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
          curUrl
        )
        const isConnected = Boolean(signalingRef.current?.connected)
        const shouldSwitch = Boolean(opts?.autoSwitch) || (!isConnected && (isLanOrLocalUrl || best.sameAccountMatch))

        updateSettings({
          backboneNodes: nextNodes,
          ...(shouldSwitch ? { signalingUrl: targetUrl, activeBackboneNodeId: 'node-lan' } : {}),
        })

        if (!opts?.silent) {
          pushToast(
            'success',
            `已自动发现并配置局域网${best.sameAccountMatch ? '同账号' : ''}节点：${best.hostname} (${best.host})`
          )
        }
        return { ...res, selected: best, nextNodes, switched: shouldSwitch }
      } catch {
        return null
      }
    },
    [pushToast, updateSettings]
  )

  const lanDiscoveryBootDoneRef = useRef(false)
  useEffect(() => {
    if (!window.easyRemoteNative?.discoverLanSignaling) return
    const timer = window.setTimeout(() => {
      if (!lanDiscoveryBootDoneRef.current) {
        lanDiscoveryBootDoneRef.current = true
        discoverLanSignaling({ autoSwitch: false, silent: true })
        return
      }
      if (!signalingRef.current?.connected) {
        discoverLanSignaling({ autoSwitch: false, silent: true })
      }
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [discoverLanSignaling, settings.account?.loggedIn, settings.account?.accountId])

  const probeAndSelectBestStun = useCallback(
    async (silent = true) => {
      const bridge = window.easyRemoteNative
      if (!bridge?.probeStunServers) return null
      try {
        const res = await bridge.probeStunServers()
        if (res?.ok && Array.isArray(res.servers)) {
          setStunProbeResults(res.servers)
          if (Array.isArray(res.recommendedUrls) && res.recommendedUrls.length > 0) {
            preferredStunUrlsRef.current = res.recommendedUrls
            rtcRef.current?.setPreferredStunServers(res.recommendedUrls)
            if (!silent) {
              const top = res.servers.find((s) => s.selected)
              pushToast(
                'success',
                top
                  ? `STUN 自动择优完成：已启用最快 ${res.recommendedUrls.length} 路（最优 ${top.name} ${top.rttMs}ms）`
                  : `STUN 自动择优完成：已启用最快 ${res.recommendedUrls.length} 路`
              )
            }
          } else if (!silent) {
            pushToast('warning', '当前网络未能连通 STUN 节点，P2P 将回退默认配置')
          }
        }
        return res
      } catch {
        return null
      }
    },
    [pushToast]
  )

  useEffect(() => {
    if (!window.easyRemoteNative?.probeStunServers) return
    const bootTimer = window.setTimeout(() => {
      probeAndSelectBestStun(true)
    }, 1800)
    const periodicTimer = window.setInterval(() => {
      if (appLowPowerRef.current) return
      probeAndSelectBestStun(true)
    }, 300_000)
    return () => {
      window.clearTimeout(bootTimer)
      window.clearInterval(periodicTimer)
    }
  }, [probeAndSelectBestStun])

  return (
    <AppContext.Provider
      value={{
        clientId,
        localCodeId,
        isElectronRuntime,
        accessibilityTrusted,
        screenRecordingGranted,
        refreshPrivacyPermissions,
        signalingConnected,
        signalingRttMs,
        rttHistory,
        lanIps,
        liveMediaStream,
        relayFrame,
        liveStats,
        connectionState,
        reconnectActiveSession,
        remoteCursor,
        toggleNativeMediaEngine,
        toggleControllerMic,
        kickRemoteDevice,
        remoteControlUntrusted,
        dismissRemoteUntrusted: () => setRemoteControlUntrusted(false),
        remoteCaptureUntrusted,
        dismissRemoteCaptureUntrusted: () => setRemoteCaptureUntrusted(false),
        remoteDisplayModes,
        reconfigureRemoteStream,
        switchTransportMode,
        toggleHostPrivacyScreen,
        toggleHostMute,
        createRemoteVirtualDisplay,
        removeRemoteVirtualDisplay,
        sendTransferTaskControl,
        subscribeNativeMediaPackets,
        sendAnnotationStroke,
        clearAnnotations,
        switchRemoteDisplay,
        getSignalingHttpUrl,
        requestRemoteOpenAccessibility,
        requestRemoteOpenScreenRecording,
        incomingRequest,
        respondIncomingRequest,
        activeControlledSession,
        controlledSessions,
        disconnectControlledSession,
        disconnectAllControlledSessions,
        connectStage,
        connectStartedAt,
        markFirstFrameRendered,
        pasteFileTransfer,
        updatePasteFileTransfer,
        dismissPasteFileTransfer,
        loginAccount,
        logoutAccount,
        sendControlInput,
        requestRemoteRpc,
        subscribeRemoteTermOutput,
        subscribeRemoteTermExit,
        chromeDeviceId,
        openChrome: setChromeDeviceId,
        closeChrome: () => setChromeDeviceId(null),
        subscribeRemoteChromeFrame,
        subscribeRemoteChromeState,
        subscribeRemoteChromeStopped,
        cdpTunnels,
        startCdpTunnel,
        stopCdpTunnel,
        signalingUrl: settings.signalingUrl || signalingRef.current?.getUrl() || 'ws://127.0.0.1:9446',
        startLocalLoopbackStream,
        activeTab,
        setActiveTab,
        devices,
        deviceSnapshots,
        refreshDeviceSnapshot,
        selectedDeviceId,
        setSelectedDeviceId,
        selectedDevice,
        favorites,
        settings,
        updateSettings,
        portMappings,
        secondScreen,
        setSecondScreen,
        connectSecondScreen,
        disconnectSecondScreen,
        startWirelessSecondScreen,
        stopWirelessSecondScreen,
        flipSecondScreenOrientation,
        setSecondScreenScaleMode,
        activeSession,
        startSession,
        connectByAssistCode,
        updateSession,
        closeSession,
        minimizeSession,
        restoreSession,
        renameDevice,
        deleteDevice,
        wakeOnLanDevice,
        wakingDeviceIds,
        takeoverDevice,
        restartOrShutdownDevice,
        togglePinQuickApp,
        addQuickApp,
        addFavorite,
        updateFavorite,
        deleteFavorite,
        localAllowAssist,
        setLocalAllowAssist,
        localAssistCode,
        refreshLocalAssistCode,
        fileTransferDeviceId,
        openFileTransfer: setFileTransferDeviceId,
        closeFileTransfer: () => setFileTransferDeviceId(null),
        localFiles,
        remoteFiles,
        setLocalFiles,
        setRemoteFiles,
        transferTasks,
        enqueueTransfer,
        updateTransferTask,
        pauseTransfer,
        resumeTransfer,
        cancelTransfer,
        getTransferStatus,
        clearCompletedTransfers,
        openDesktopInNewWindow,
        openPipWindow,
        terminalDeviceId,
        openTerminal: setTerminalDeviceId,
        closeTerminal: () => setTerminalDeviceId(null),
        portMappingDeviceId,
        openPortMapping: setPortMappingDeviceId,
        closePortMapping: () => setPortMappingDeviceId(null),
        addPortMapping,
        togglePortMapping,
        deletePortMapping,
        scanDevicePorts,
        settingsOpen,
        settingsCategory,
        openSettings,
        closeSettings,
        serverStatus: signalingConnected ? 'connected' : 'reconnecting',
        reconnectServer,
        discoverLanSignaling,
        stunProbeResults,
        probeAndSelectBestStun,
        toasts,
        pushToast,
        dismissToast,
      }}
    >
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
