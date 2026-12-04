import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import { DEFAULT_LOCAL_HTTP_URL } from '../../shared/endpoints.mjs'
import {
  AUTH_STATES,
  createAuthStateMachine,
  type AuthSessionState,
} from '../../shared/stateMachines.mjs'
import { formatAccountDisplay, maskPhone, parseAccountIdentifier } from '../../shared/accountIdentity.mjs'
import { DEFAULT_SETTINGS } from '../data/mockData'
import { accountDeleteDevice, accountKick, authLogin, authVerify } from '../services/apiClient'
import { RemotePeerSummary, SignalingClient } from '../services/signalingClient'
import { AccountProfile, AppSettings, ToastItem } from '../types/remote'

export interface AuthControllerDeps {
  signalingConnected: boolean
  signalingUrl: string
  signalingRef: React.MutableRefObject<SignalingClient | null>
  settingsRef: React.MutableRefObject<AppSettings>
  updateSettings: (patch: Partial<AppSettings>) => void
  setOfflineBoundPeers: React.Dispatch<React.SetStateAction<RemotePeerSummary[]>>
  pushToast: (type: ToastItem['type'], message: string) => void
}

/**
 * Manages authenticated account login/registration, logout, token verification, and bound-device kicking.
 */
export function useAuthController({
  signalingConnected,
  signalingUrl,
  signalingRef,
  settingsRef,
  updateSettings,
  setOfflineBoundPeers,
  pushToast,
}: AuthControllerDeps) {
  const authFsmRef = useRef(
    createAuthStateMachine(
      settingsRef.current.account?.loggedIn && settingsRef.current.account?.token
        ? AUTH_STATES.AUTHENTICATED
        : AUTH_STATES.SIGNED_OUT
    )
  )
  const [authState, setAuthState] = useState<AuthSessionState>(() => authFsmRef.current.getState())

  const transitionAuth = useCallback((next: AuthSessionState, meta?: Record<string, unknown>) => {
    const fsm = authFsmRef.current
    if (fsm.getState() === next) return true
    const res = fsm.transition(next, meta)
    if (res.ok) {
      setAuthState(fsm.getState())
    }
    return res.ok
  }, [])

  const markAuthExpired = useCallback(
    (reason = 'auth_required') => {
      transitionAuth(AUTH_STATES.EXPIRED, { reason })
      transitionAuth(AUTH_STATES.SIGNED_OUT, { reason })
    },
    [transitionAuth]
  )

  const markAuthKicked = useCallback(
    (reason = 'session_kicked') => {
      transitionAuth(AUTH_STATES.KICKED, { reason })
      transitionAuth(AUTH_STATES.SIGNED_OUT, { reason })
    },
    [transitionAuth]
  )

  useEffect(() => {
    if (!signalingConnected) return
    const curAcc = settingsRef.current.account
    if (!curAcc?.loggedIn) return
    const tok = String(curAcc.token || '').trim()
    if (!tok) {
      markAuthExpired('missing_token')
      updateSettings({ account: { ...curAcc, loggedIn: false, token: undefined }, clearAccountToken: true } as any)
      return
    }
    const baseUrl = signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
    authVerify({
      baseUrl,
      signalingToken: settingsRef.current.signalingToken,
      accountToken: tok,
    }).then((res) => {
      if (res.status === 501) {
        return
      }
      if (res.status === 401) {
        markAuthExpired('verify_401')
        const latest = settingsRef.current.account || curAcc
        updateSettings({ account: { ...latest, loggedIn: false, token: undefined }, clearAccountToken: true } as any)
        return
      }
      if (res.ok) {
        if (authFsmRef.current.getState() === AUTH_STATES.SIGNED_OUT) {
          transitionAuth(AUTH_STATES.AUTHENTICATING, { reason: 'verify_restore' })
        }
        transitionAuth(AUTH_STATES.AUTHENTICATED, { reason: 'verify_ok' })
        if (res.data?.account) {
          const srv = res.data.account
          const latest = settingsRef.current.account || curAcc
          if (
            (srv.email ?? '') !== (latest.email ?? '') ||
            (srv.phone ?? '') !== (latest.phone ?? '') ||
            (srv.nickname && srv.nickname !== latest.nickname)
          ) {
            updateSettings({
              account: {
                ...latest,
                nickname: srv.nickname || latest.nickname,
                email: srv.email ?? latest.email,
                phone: srv.phone ?? latest.phone,
              },
            })
          }
        }
        if (Array.isArray(res.data?.offlineDevices)) {
          setOfflineBoundPeers(res.data.offlineDevices)
        }
      }
    })
  }, [
    markAuthExpired,
    signalingConnected,
    signalingUrl,
    settingsRef,
    setOfflineBoundPeers,
    signalingRef,
    transitionAuth,
    updateSettings,
  ])

  const loginAccount = useCallback(
    async (profile: {
      identifier?: string
      accountId?: string
      email?: string
      phone?: string
      registerType?: 'email' | 'phone'
      nickname?: string
      password?: string
      mode?: 'login' | 'register'
    }) => {
      const mode = profile.mode === 'register' ? 'register' : 'login'
      const rawIdentifier = String(
        profile.identifier ||
          (profile.registerType === 'email'
            ? profile.email
            : profile.registerType === 'phone'
              ? profile.phone
              : profile.email || profile.phone || profile.accountId) ||
          ''
      ).trim()
      const parsed = parseAccountIdentifier(rawIdentifier, mode === 'register' ? profile.registerType : undefined)
      if (parsed.type === 'invalid') {
        pushToast('error', parsed.error || '请输入有效的邮箱地址、手机号或账号 ID')
        return false
      }
      const fallbackNick =
        parsed.type === 'email'
          ? parsed.value.split('@')[0]
          : parsed.type === 'phone'
            ? `手机用户 ${parsed.value.slice(-4)}`
            : `用户 ${parsed.value.slice(-4)}`
      const baseNick = (profile.nickname || '').trim() || (mode === 'register' ? fallbackNick : '')
      const baseUrl = signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
      transitionAuth(AUTH_STATES.AUTHENTICATING, { mode, identifier: parsed.value })
      const res = await authLogin(
        { baseUrl, signalingToken: settingsRef.current.signalingToken },
        {
          identifier: parsed.value,
          accountId: parsed.type === 'legacy_id' ? parsed.value : undefined,
          email: parsed.type === 'email' ? parsed.value : profile.email,
          phone: parsed.type === 'phone' ? parsed.value : profile.phone,
          registerType: profile.registerType,
          nickname: baseNick,
          password: profile.password || '',
          mode,
        }
      )
      if (!res.ok || !res.data?.account?.token) {
        transitionAuth(AUTH_STATES.SIGNED_OUT, { reason: 'login_failed' })
        pushToast('error', res.message || '账号验证失败，请核对信息与密码')
        return false
      }
      const srvAcc = res.data.account
      const nextAcc: AccountProfile = {
        accountId: srvAcc.accountId,
        nickname: srvAcc.nickname,
        email: srvAcc.email ?? (parsed.type === 'email' ? parsed.value : ''),
        phone: srvAcc.phone ?? (parsed.type === 'phone' ? maskPhone(parsed.value) : ''),
        token: srvAcc.token,
        loggedIn: true,
      }
      transitionAuth(AUTH_STATES.AUTHENTICATED, { accountId: nextAcc.accountId, mode })
      if (Array.isArray(res.data.offlineDevices)) {
        setOfflineBoundPeers(res.data.offlineDevices)
      }
      updateSettings({ account: nextAcc })
      const label = formatAccountDisplay(nextAcc)
      pushToast(
        'success',
        `${mode === 'register' ? '已注册并登录' : '已登录'}账号「${nextAcc.nickname}」(${label})，同账号设备免确认直连`
      )
      return true
    },
    [pushToast, setOfflineBoundPeers, settingsRef, signalingRef, transitionAuth, updateSettings]
  )

  const logoutAccount = useCallback(() => {
    const cur = settingsRef.current.account || DEFAULT_SETTINGS.account
    transitionAuth(AUTH_STATES.SIGNED_OUT, { reason: 'user_logout' })
    setOfflineBoundPeers([])
    updateSettings({
      account: {
        ...cur,
        token: undefined,
        loggedIn: false,
      },
      clearAccountToken: true,
    } as any)
    pushToast('info', '已退出当前账号，本机已从同账号免确认列表下线')
  }, [pushToast, setOfflineBoundPeers, settingsRef, transitionAuth, updateSettings])

  const kickRemoteDevice = useCallback(
    async (targetClientId: string) => {
      const accTok = String(settingsRef.current.account?.token || '').trim()
      if (!accTok) {
        pushToast('error', '请先登录有效账号后再管理设备')
        return
      }
      const baseUrl = signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
      const res = await accountKick(
        {
          baseUrl,
          signalingToken: settingsRef.current.signalingToken,
          accountToken: accTok,
        },
        {
          accountId: settingsRef.current.account?.accountId || '',
          targetClientId,
        }
      )
      if (res.ok) {
        pushToast('success', '已将该在线设备强制下线')
      } else {
        pushToast('error', res.message || '操作失败')
      }
    },
    [pushToast, settingsRef, signalingRef]
  )

  const removeOfflineBoundDevice = useCallback(
    async (targetClientId: string) => {
      if (!settingsRef.current.account?.accountId) return
      const baseUrl = signalingRef.current?.getHttpBaseUrl() || DEFAULT_LOCAL_HTTP_URL
      await accountDeleteDevice(
        {
          baseUrl,
          signalingToken: settingsRef.current.signalingToken,
          accountToken: settingsRef.current.account?.token || '',
        },
        {
          accountId: settingsRef.current.account.accountId,
          clientId: targetClientId,
        }
      )
      setOfflineBoundPeers((prev) => prev.filter((p) => p.clientId !== targetClientId))
    },
    [setOfflineBoundPeers, settingsRef, signalingRef]
  )

  return {
    authState,
    markAuthExpired,
    markAuthKicked,
    loginAccount,
    logoutAccount,
    kickRemoteDevice,
    removeOfflineBoundDevice,
  }
}
