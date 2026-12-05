import type React from 'react'
import { ERROR_CODES, RPC_ACTIONS, WS_TYPES } from '../../shared/protocol.mjs'
import { AppSettings, Device, PortMappingRule } from '../types/remote'

export interface HostRpcDeps {
  termOwnerMapRef: React.MutableRefObject<Map<string, string>>
  chromeOwnerClientIdRef: React.MutableRefObject<string | null>
  pluginSessionOwnerMapRef: React.MutableRefObject<Map<string, string>>
  portOwnerMapRef: React.MutableRefObject<Map<string, string>>
  settingsRef: React.MutableRefObject<AppSettings>
  activeHostDisplayIndexRef: React.MutableRefObject<number>
  activeHostAudioStreamIdRef: React.MutableRefObject<string | null>
  activeHostNativeStreamIdRef: React.MutableRefObject<string | null>
  activeHostShowsCursorRef?: React.MutableRefObject<boolean>
  screenRecordingGrantedRef: React.MutableRefObject<boolean>
  activeHostPeerIdRef: React.MutableRefObject<string | null>
  isAuthorizedSnapshotPeer?: (fromClientId: string) => boolean
  onNativeVideoActive?: (active: boolean) => void
  onPrivacyScreenChanged?: (mode: string) => void
  onSystemMuteChanged?: (muted: boolean) => void
  onVirtualDisplayCreated?: (displayId: number) => void
  onVirtualDisplayRemoved?: (displayId: number) => void
  buildTunnelWsUrl: (
    baseSignalUrl: string,
    tunnelId: string,
    role: 'controller' | 'host',
    token?: string,
    accountToken?: string
  ) => string
}

/**
 * Executes an incoming host-side RPC action routed from a remote controller.
 */
export function createHostRpcHandler(deps: HostRpcDeps) {
  return async function executeHostRpc(
    action: string,
    payload: Record<string, any>,
    fromClientId: string,
    reply: (ok: boolean, dataOrErr: any) => void
  ) {
    const bridge = window.easyRemoteNative
    if (!bridge) {
      reply(false, '对端运行在浏览器模式，不支持宿主机文件系统/终端 RPC（请使用 Electron 客户端）')
      return
    }
    try {
      switch (action) {
        case RPC_ACTIONS.FS_LIST:
          reply(true, await bridge.fsList(payload?.path || ''))
          break
        case RPC_ACTIONS.FS_LIST_RECURSIVE:
          reply(true, await bridge.fsListRecursive?.(payload?.path || ''))
          break
        case RPC_ACTIONS.FS_MKDIR:
          reply(true, await bridge.fsMkdir(payload?.parentDir || '', payload?.name || '新建文件夹'))
          break
        case RPC_ACTIONS.FS_REMOVE:
          reply(true, await bridge.fsRemove?.(payload?.path || ''))
          break
        case RPC_ACTIONS.FS_RENAME:
          reply(true, await bridge.fsRename?.(payload?.path || '', payload?.newName || ''))
          break
        case RPC_ACTIONS.FS_READ_FILE:
          reply(true, await bridge.fsRead(payload?.path || '', payload?.offset, payload?.length))
          break
        case RPC_ACTIONS.FS_WRITE_FILE:
          reply(
            true,
            await bridge.fsWrite(
              payload?.targetDir || '~/Downloads/EasyRemote',
              payload?.fileName || 'file.bin',
              payload?.base64 || ''
            )
          )
          break
        case RPC_ACTIONS.FS_TRANSFER_INIT:
          reply(true, await bridge.fsTransferInit(payload || {}))
          break
        case RPC_ACTIONS.FS_TRANSFER_CHUNK:
          reply(true, await bridge.fsTransferChunk(payload || {}))
          break
        case RPC_ACTIONS.FS_TRANSFER_COMPLETE:
          reply(true, await bridge.fsTransferComplete(payload || {}))
          break
        case RPC_ACTIONS.TERM_CHECK_ENV:
          reply(true, await bridge.termCheckEnv())
          break
        case RPC_ACTIONS.TERM_LIST:
          reply(true, await bridge.termList())
          break
        case RPC_ACTIONS.TERM_OPEN:
          if (payload?.termId) deps.termOwnerMapRef.current.set(payload.termId, fromClientId)
          reply(
            true,
            await bridge.termOpen(payload?.termId, payload?.cwd, payload?.name, {
              cols: payload?.cols,
              rows: payload?.rows,
              useTmux: payload?.useTmux,
              attachExisting: payload?.attachExisting,
            })
          )
          break
        case RPC_ACTIONS.TERM_ATTACH:
          if (payload?.termId) deps.termOwnerMapRef.current.set(payload.termId, fromClientId)
          reply(
            true,
            await bridge.termAttach(payload?.termId, {
              cols: payload?.cols,
              rows: payload?.rows,
              replay: payload?.replay,
            })
          )
          break
        case RPC_ACTIONS.TERM_RESIZE:
          reply(true, await bridge.termResize(payload?.termId, payload?.cols || 100, payload?.rows || 30))
          break
        case RPC_ACTIONS.TERM_RENAME:
          reply(true, await bridge.termRename(payload?.termId, payload?.name || ''))
          break
        case RPC_ACTIONS.TERM_INPUT:
          reply(true, await bridge.termInput(payload?.termId, payload?.data || ''))
          break
        case RPC_ACTIONS.TERM_DETACH:
          if (payload?.termId && deps.termOwnerMapRef.current.get(payload.termId) === fromClientId) {
            deps.termOwnerMapRef.current.delete(payload.termId)
          }
          reply(true, await bridge.termDetach(payload?.termId))
          break
        case RPC_ACTIONS.TERM_KILL:
          if (payload?.termId) deps.termOwnerMapRef.current.delete(payload.termId)
          reply(true, await bridge.termKill(payload?.termId))
          break
        case RPC_ACTIONS.TERM_CLOSE:
          if (payload?.termId) deps.termOwnerMapRef.current.delete(payload.termId)
          reply(true, await bridge.termClose(payload?.termId, { detachOnly: Boolean(payload?.detachOnly) }))
          break
        case RPC_ACTIONS.CHROME_CHECK_ENV:
          reply(true, await bridge.chromeCheckEnv())
          break
        case RPC_ACTIONS.CHROME_START:
          deps.chromeOwnerClientIdRef.current = fromClientId
          reply(true, await bridge.chromeStart(payload || {}))
          break
        case RPC_ACTIONS.CHROME_STOP:
          reply(true, await bridge.chromeStop())
          break
        case RPC_ACTIONS.CHROME_LIST_TABS:
          reply(true, await bridge.chromeListTabs())
          break
        case RPC_ACTIONS.CHROME_OPEN_TAB:
          reply(true, await bridge.chromeOpenTab(payload?.url))
          break
        case RPC_ACTIONS.CHROME_CLOSE_TAB:
          reply(true, await bridge.chromeCloseTab(payload?.targetId))
          break
        case RPC_ACTIONS.CHROME_ATTACH:
          deps.chromeOwnerClientIdRef.current = fromClientId
          reply(true, await bridge.chromeAttachTab(payload?.targetId, payload || {}))
          break
        case RPC_ACTIONS.CHROME_DETACH:
          if (deps.chromeOwnerClientIdRef.current === fromClientId) {
            deps.chromeOwnerClientIdRef.current = null
          }
          reply(true, await bridge.chromeDetachTab())
          break
        case RPC_ACTIONS.CHROME_NAVIGATE:
          reply(true, await bridge.chromeNavigate(payload?.targetId, payload?.url || ''))
          break
        case RPC_ACTIONS.CHROME_NAV_ACTION:
          reply(true, await bridge.chromeNavAction(payload?.targetId, payload?.action || 'reload'))
          break
        case RPC_ACTIONS.CHROME_RESIZE:
          reply(true, await bridge.chromeResize(payload?.targetId, payload?.width || 1280, payload?.height || 800))
          break
        case RPC_ACTIONS.CHROME_INPUT:
          reply(true, await bridge.chromeInput(payload?.targetId, payload?.event || payload || {}))
          break
        case RPC_ACTIONS.CHROME_ACK_FRAME:
          reply(
            true,
            (await bridge.chromeAckFrame?.(payload?.targetId, {
              frameSeq: Number(payload?.frameSeq || 0),
              ts: typeof payload?.ts === 'number' ? payload.ts : undefined,
            })) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_LIST:
          reply(true, (await bridge.pluginList?.()) || { ok: false, plugins: [] })
          break
        case RPC_ACTIONS.PLUGIN_SET_ENABLED:
          reply(
            true,
            (await bridge.pluginSetEnabled?.(
              payload?.pluginId,
              Boolean(payload?.enabled),
              payload?.approvedPermissions
            )) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_SAVE_CONFIG:
          reply(
            true,
            (await bridge.pluginSaveConfig?.(payload?.pluginId, payload?.configPatch || {})) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_HEALTH:
          reply(true, (await bridge.pluginHealth?.(payload?.pluginId)) || { ok: false })
          break
        case RPC_ACTIONS.PLUGIN_DISCOVER:
          reply(true, (await bridge.pluginDiscover?.(payload?.pluginId)) || { ok: false, targets: [] })
          break
        case RPC_ACTIONS.PLUGIN_LAUNCH:
          reply(true, (await bridge.pluginLaunch?.(payload?.pluginId, payload || {})) || { ok: false })
          break
        case RPC_ACTIONS.PLUGIN_SESSION_START: {
          const sessionId =
            String(payload?.sessionId || '') ||
            `ps_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
          deps.pluginSessionOwnerMapRef.current.set(sessionId, fromClientId)
          const startRes = await bridge.pluginSessionStart?.(payload?.pluginId, {
            ...(payload || {}),
            sessionId,
          })
          if (!startRes?.ok) {
            deps.pluginSessionOwnerMapRef.current.delete(sessionId)
          }
          reply(true, startRes || { ok: false, error: 'plugin_session_unavailable' })
          break
        }
        case RPC_ACTIONS.PLUGIN_SESSION_INPUT:
          reply(
            true,
            (await bridge.pluginSessionInput?.(payload?.sessionId, payload?.event || {})) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_SESSION_ACTION:
          reply(
            true,
            (await bridge.pluginSessionAction?.(
              payload?.sessionId,
              payload?.actionId,
              payload || {}
            )) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_SESSION_RESIZE:
          reply(
            true,
            (await bridge.pluginSessionResize?.(
              payload?.sessionId,
              Number(payload?.width || 1280),
              Number(payload?.height || 800)
            )) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_SESSION_ACK:
          reply(
            true,
            (await bridge.pluginSessionAck?.(
              payload?.sessionId,
              Number(payload?.frameSeq || 0)
            )) || { ok: false }
          )
          break
        case RPC_ACTIONS.PLUGIN_SESSION_STOP:
          if (payload?.sessionId) {
            deps.pluginSessionOwnerMapRef.current.delete(String(payload.sessionId))
          }
          reply(true, (await bridge.pluginSessionStop?.(payload?.sessionId)) || { ok: true })
          break
        case RPC_ACTIONS.PORT_SCAN:
          reply(
            true,
            (await bridge.portScan?.(payload || {})) || {
              ok: false,
              services: [],
              error: 'port_scan_unavailable',
            }
          )
          break
        case RPC_ACTIONS.PORT_OPEN: {
          if (payload?.connId) deps.portOwnerMapRef.current.set(payload.connId, fromClientId)
          const signalUrl = deps.settingsRef.current.signalingUrl
          const signalToken = deps.settingsRef.current.signalingToken
          const accountToken = deps.settingsRef.current.account?.loggedIn
            ? deps.settingsRef.current.account?.token || ''
            : ''
          let hostTunnelWsUrl = ''
          if (payload?.binary && payload?.tunnelId) {
            try {
              hostTunnelWsUrl = deps.buildTunnelWsUrl(signalUrl, payload.tunnelId, 'host', signalToken, accountToken)
            } catch {
              hostTunnelWsUrl = ''
            }
          }
          const openRes = await bridge.remotePortOpen(
            payload?.connId,
            payload?.host || '127.0.0.1',
            payload?.port,
            { tunnelWsUrl: hostTunnelWsUrl, signalUrl }
          )
          if (!openRes?.ok && payload?.connId) {
            deps.portOwnerMapRef.current.delete(payload.connId)
          }
          reply(true, openRes)
          break
        }
        case RPC_ACTIONS.PORT_DATA:
          reply(true, await bridge.remotePortWrite(payload?.connId, payload?.base64))
          break
        case RPC_ACTIONS.PORT_CLOSE:
          if (payload?.connId) deps.portOwnerMapRef.current.delete(payload.connId)
          reply(true, await bridge.remotePortClose(payload?.connId))
          break
        case RPC_ACTIONS.LIST_DISPLAY_MODES:
          reply(
            true,
            await bridge.injectInput({
              type: 'list_display_modes',
              displayIndex: deps.activeHostDisplayIndexRef.current,
            })
          )
          break
        case RPC_ACTIONS.SYSTEM_METRICS:
          reply(true, await bridge.getSystemMetrics())
          break
        case RPC_ACTIONS.PRIVACY_SCREEN: {
          const mode = payload?.mode || 'off'
          const privRes = await bridge.setPrivacyScreen({
            mode,
            screensaverPreset: payload?.screensaverPreset,
            customWallpaper: payload?.customWallpaper,
          })
          if (privRes?.ok !== false) {
            deps.onPrivacyScreenChanged?.(mode)
          }
          reply(true, privRes)
          break
        }
        case RPC_ACTIONS.SYSTEM_MUTE: {
          const muted = Boolean(payload?.muted)
          const muteRes = await bridge.setSystemMute(muted)
          if (muteRes?.ok !== false) {
            deps.onSystemMuteChanged?.(muted)
          }
          reply(true, muteRes)
          break
        }
        case RPC_ACTIONS.CREATE_VIRTUAL_DISPLAY: {
          const vdRes = await bridge.createVirtualDisplay({
            width: Number(payload?.width) || 1920,
            height: Number(payload?.height) || 1080,
            refreshRate: payload?.refreshRate ? Number(payload.refreshRate) : undefined,
            hiDPI: payload?.hiDPI,
            name: payload?.name,
          })
          if (vdRes?.ok && typeof vdRes.displayId === 'number') {
            deps.onVirtualDisplayCreated?.(vdRes.displayId)
          }
          reply(true, vdRes)
          break
        }
        case RPC_ACTIONS.REMOVE_VIRTUAL_DISPLAY: {
          const did = Number(payload?.displayId || 0)
          const rmRes = await bridge.removeVirtualDisplay(payload?.displayId)
          if (did) deps.onVirtualDisplayRemoved?.(did)
          reply(true, rmRes)
          break
        }
        case RPC_ACTIONS.OPEN_ACCESSIBILITY: {
          const p = await bridge.injectInput({ type: 'prompt_accessibility' })
          await bridge.openAccessibilitySettings()
          reply(true, p)
          break
        }
        case RPC_ACTIONS.OPEN_SCREEN_RECORDING:
          await bridge.openScreenRecordingSettings()
          reply(true, { ok: true })
          break
        case 'system:start_native_media': {
          if (fromClientId && deps.activeHostPeerIdRef.current !== fromClientId) {
            reply(false, { ok: false, error: 'host_session_closed' })
            break
          }
          if (deps.activeHostAudioStreamIdRef.current) {
            await bridge.stopNativeMediaStream?.(deps.activeHostAudioStreamIdRef.current).catch(() => {})
            deps.activeHostAudioStreamIdRef.current = null
          }
          const src = await bridge.getCaptureSourceId().catch(() => null)
          const targetDid = Number(payload?.displayId || src?.displayId || 0)
          const useHostNative = Boolean(payload?.followHost) || !payload?.width || !payload?.height
          const rawW = useHostNative
            ? Number(src?.pixelWidth || src?.width || 1920)
            : Number(payload?.width || src?.pixelWidth || src?.width || 1920)
          const rawH = useHostNative
            ? Number(src?.pixelHeight || src?.height || 1080)
            : Number(payload?.height || src?.pixelHeight || src?.height || 1080)
          const scaleDown = rawW > 3840 ? 3840 / rawW : 1
          const targetWidth = Math.max(320, Math.round((rawW * scaleDown) / 2) * 2)
          const targetHeight = Math.max(240, Math.round((rawH * scaleDown) / 2) * 2)
          const defaultBitrate = targetWidth >= 3000 ? 40_000_000 : 16_000_000
          const showsCursor = Boolean(payload?.showsCursor)
          if (deps.activeHostShowsCursorRef) {
            deps.activeHostShowsCursorRef.current = showsCursor
          }
          const res = await bridge.startNativeMediaStream({
            streamId: 'main-remote',
            displayId: targetDid,
            width: targetWidth,
            height: targetHeight,
            fps: Number(payload?.fps || 60),
            bitrate: Number(payload?.bitrate || defaultBitrate),
            codec: payload?.codec || 'h264',
            colorMode: payload?.colorMode || 'normal',
            hdr: Boolean(payload?.hdr),
            showsCursor,
            captureAudio: true,
            audioOnly: false,
            directMediaWsUrl: typeof payload?.directMediaWsUrl === 'string' ? payload.directMediaWsUrl : undefined,
          })
          if (res?.ok && fromClientId && deps.activeHostPeerIdRef.current !== fromClientId) {
            await bridge.stopNativeMediaStream?.('main-remote').catch(() => {})
            reply(false, { ok: false, error: 'host_session_closed' })
            break
          }
          if (res?.ok) {
            deps.activeHostNativeStreamIdRef.current = 'main-remote'
            deps.onNativeVideoActive?.(true)
          }
          reply(true, res)
          break
        }
        case 'system:reconfigure_native_media': {
          const showsCursor =
            typeof payload?.showsCursor === 'boolean' ? payload.showsCursor : undefined
          if (typeof showsCursor === 'boolean' && deps.activeHostShowsCursorRef) {
            deps.activeHostShowsCursorRef.current = showsCursor
          }
          const r = await bridge.reconfigureNativeMediaStream?.('main-remote', {
            bitrate: payload?.bitrate ? Number(payload.bitrate) : undefined,
            fps: payload?.fps ? Number(payload.fps) : undefined,
            ...(typeof showsCursor === 'boolean' ? { showsCursor } : {}),
          })
          reply(true, r || { ok: false })
          break
        }
        case RPC_ACTIONS.LAUNCH_APP:
          reply(true, (await bridge.launchApp?.(payload?.appName || '')) || { ok: false })
          break
        case RPC_ACTIONS.POWER_ACTION:
          reply(true, (await bridge.powerAction?.(payload?.action || 'restart')) || { ok: false })
          break
        case RPC_ACTIONS.SYSTEM_SNAPSHOT: {
          const peerAllowed = Boolean(
            fromClientId &&
              (fromClientId === deps.activeHostPeerIdRef.current ||
                (deps.settingsRef.current.allowSameAccountControl !== false &&
                  deps.isAuthorizedSnapshotPeer?.(fromClientId)))
          )
          if (!peerAllowed) {
            reply(false, '未授权获取屏幕快照')
            break
          }
          if (!bridge.captureDisplayFrame) {
            reply(true, { ok: false, error: 'capture_unsupported' })
            break
          }
          const maxEdge = Math.min(720, Math.max(240, Number(payload?.maxEdge) || 640))
          const quality = Math.min(80, Math.max(35, Number(payload?.quality) || 68))
          reply(true, await bridge.captureDisplayFrame({ maxEdge, quality }))
          break
        }
        case 'system:stop_native_media':
          if (deps.activeHostNativeStreamIdRef.current) {
            await bridge.stopNativeMediaStream?.(deps.activeHostNativeStreamIdRef.current).catch(() => {})
            deps.activeHostNativeStreamIdRef.current = null
          }
          deps.onNativeVideoActive?.(false)
          if (deps.screenRecordingGrantedRef.current && deps.activeHostPeerIdRef.current) {
            bridge
              .startNativeMediaStream?.({ streamId: 'main-audio', displayId: 0, audioOnly: true, captureAudio: true })
              .then((r) => {
                if (r?.ok) deps.activeHostAudioStreamIdRef.current = 'main-audio'
              })
              .catch(() => {})
          }
          reply(true, { ok: true })
          break
        default:
          reply(false, `未知 RPC 动作: ${action}`)
      }
    } catch (err: any) {
      reply(false, err?.message || '宿主执行失败')
    }
  }
}

export interface LocalActionDeps {
  clientId: string
  devicesRef: React.MutableRefObject<Device[]>
  portMappingsRef: React.MutableRefObject<PortMappingRule[]>
  settingsRef: React.MutableRefObject<AppSettings>
  addPortMappingRef: React.MutableRefObject<
    ((rule: Omit<PortMappingRule, 'id' | 'bytesTransferred'> & { bytesTransferred?: string }) => Promise<{ ok: boolean; ruleId?: string; localPort?: number; code?: string; error?: string }>) | null
  >
  sendSignalingMessage: (payload: Record<string, any>) => void
}

/**
 * Handles trusted loopback CLI / MCP local actions routed through signaling to the active Electron window.
 */
export function createLocalActionHandler(deps: LocalActionDeps) {
  return async function handleLocalActionMessage(msg: Record<string, any>) {
    const respondLocalAction = (ok: boolean, dataOrErr: Record<string, any> = {}, code?: string) => {
      deps.sendSignalingMessage({
        type: WS_TYPES.LOCAL_ACTION_RESPONSE,
        requestId: msg.requestId,
        ok,
        data: ok ? dataOrErr : undefined,
        code: !ok ? code || ERROR_CODES.LOCAL_ACTION_FAILED : undefined,
        error: !ok ? dataOrErr.error || '本地动作执行失败' : undefined,
      })
    }
    try {
      const action = String(msg.action || '')
      const payload = (msg.payload || {}) as Record<string, any>
      if (action === 'open_window') {
        const kind = String(payload.kind || '')
        const targetCid = String(payload.clientId || '')
        const dev =
          deps.devicesRef.current.find((d) => d.clientId === targetCid || d.id === targetCid) ||
          (payload.device
            ? ({
                id: `live_${targetCid}`,
                clientId: targetCid,
                name: payload.device.name || 'EasyRemote 设备',
                ip: payload.device.ip || '',
                os: payload.device.os || 'macos',
                isLocal: targetCid === deps.clientId,
              } as any)
            : null)
        if (!dev) {
          respondLocalAction(false, { error: '未找到目标设备' }, ERROR_CODES.TARGET_OFFLINE)
          return
        }
        const winParams = {
          deviceId: dev.id,
          clientId: dev.clientId || targetCid,
          name: dev.name,
          ip: dev.ip || '',
          os: dev.os || 'macos',
          isLocal: Boolean(dev.isLocal || targetCid === deps.clientId),
          signalUrl: deps.settingsRef.current.signalingUrl,
        }
        let winRes: any = null
        if (kind === 'desktop') {
          winRes = await window.easyRemoteNative?.openDesktopWindow?.(winParams)
        } else if (kind === 'chrome') {
          winRes = await window.easyRemoteNative?.openChromeWindow?.(winParams)
        } else if (kind === 'terminal') {
          winRes = await window.easyRemoteNative?.openTerminalWindow?.(winParams)
        } else {
          respondLocalAction(false, { error: `不支持的窗口类型: ${kind}` }, 'INVALID_KIND')
          return
        }
        if (winRes?.ok) {
          respondLocalAction(true, { kind, clientId: targetCid, reused: Boolean(winRes.reused) })
        } else {
          respondLocalAction(false, { error: winRes?.error || '弹出独立窗口失败' }, 'OPEN_WINDOW_FAILED')
        }
        return
      }
      if (action === 'create_tunnel') {
        const targetCid = String(payload.clientId || '')
        const remotePort = Number(payload.remotePort)
        const remoteHost = String(payload.remoteHost || '127.0.0.1').trim() || '127.0.0.1'
        const dev =
          deps.devicesRef.current.find((d) => d.clientId === targetCid || d.id === targetCid) ||
          (payload.device
            ? ({
                id: `live_${targetCid}`,
                clientId: targetCid,
                name: payload.device.name || 'EasyRemote 设备',
                ip: payload.device.ip || '',
                os: payload.device.os || 'macos',
                isLocal: targetCid === deps.clientId,
              } as any)
            : null)
        if (!dev) {
          respondLocalAction(false, { error: '未找到目标在线设备' }, ERROR_CODES.TARGET_OFFLINE)
          return
        }
        const existing = deps.portMappingsRef.current.find(
          (r) =>
            (r.deviceId === dev.id || r.targetClientId === targetCid) &&
            r.enabled &&
            Number(r.remotePort) === remotePort &&
            (r.remoteHost || '127.0.0.1') === remoteHost &&
            (payload.localPort === undefined || Number(r.localPort) === Number(payload.localPort))
        )
        if (existing) {
          respondLocalAction(true, { localPort: existing.localPort, ruleId: existing.id, reused: true })
          return
        }
        let chosenLocalPort =
          payload.localPort !== undefined && Number(payload.localPort) > 0
            ? Number(payload.localPort)
            : remotePort >= 1024
              ? remotePort
              : remotePort + 10000
        if (payload.localPort === undefined) {
          const usedPorts = new Set(deps.portMappingsRef.current.map((r) => Number(r.localPort)))
          while (usedPorts.has(chosenLocalPort) && chosenLocalPort < 65000) {
            chosenLocalPort =
              chosenLocalPort < 55000 && chosenLocalPort === remotePort ? remotePort + 10000 : chosenLocalPort + 1
          }
        }
        if (!deps.addPortMappingRef.current) {
          respondLocalAction(false, { error: '端口映射模块尚未初始化' }, 'UNAVAILABLE')
          return
        }
        const addRes = await deps.addPortMappingRef.current({
          deviceId: dev.id,
          targetClientId: dev.clientId || targetCid,
          name: String(payload.name || `API 映射 :${remotePort}`),
          protocol: 'TCP',
          localPort: chosenLocalPort,
          remoteHost,
          remotePort,
          enabled: true,
        })
        if (addRes.ok) {
          respondLocalAction(true, {
            localPort: addRes.localPort || chosenLocalPort,
            ruleId: addRes.ruleId,
            reused: false,
          })
        } else {
          respondLocalAction(false, { error: addRes.error || '创建隧道失败' }, addRes.code || 'TUNNEL_FAILED')
        }
        return
      }
      respondLocalAction(false, { error: `未知本地动作: ${action}` }, 'UNKNOWN_ACTION')
    } catch (err: any) {
      respondLocalAction(false, { error: err?.message || '执行本地动作异常' }, 'LOCAL_ACTION_ERROR')
    }
  }
}
