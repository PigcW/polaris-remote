import { API_PATHS, AUTH_HEADERS } from '../../shared/protocol.mjs'
import { DEFAULT_LOCAL_HTTP_URL } from '../../shared/endpoints.mjs'

export interface ApiClientContext {
  baseUrl?: string
  signalingToken?: string
  accountToken?: string
}

export interface ApiResult<T = any> {
  ok: boolean
  status: number
  code?: string
  message?: string
  data?: T
}

function normalizeBaseUrl(baseUrl?: string): string {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '')
  return clean || DEFAULT_LOCAL_HTTP_URL
}

function buildHeaders(ctx: ApiClientContext = {}, extra: Record<string, string> = {}, includeJson = true): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  if (includeJson && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }
  const sigTok = String(ctx.signalingToken || '').trim()
  if (sigTok) {
    headers[AUTH_HEADERS.AUTHORIZATION] = `Bearer ${sigTok}`
  }
  const accTok = String(ctx.accountToken || '').trim()
  if (accTok) {
    headers[AUTH_HEADERS.ACCOUNT_TOKEN] = accTok
  }
  return headers
}

export async function apiRequest<T = any>(
  ctx: ApiClientContext,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number; headers?: Record<string, string> } = {}
): Promise<ApiResult<T>> {
  const base = normalizeBaseUrl(ctx.baseUrl)
  const method = init.method || 'GET'
  const timeoutMs = init.timeoutMs ?? 8000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const hasBody = init.body !== undefined
  try {
    const resp = await fetch(`${base}${path}`, {
      method,
      headers: buildHeaders(ctx, init.headers, hasBody),
      body: hasBody ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    })
    const payload: any = await resp.json().catch(() => ({}))
    return {
      ok: Boolean(resp.ok && (payload?.ok !== false)),
      status: resp.status,
      code: payload?.code,
      message: payload?.message || payload?.error,
      data: payload as T,
    }
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      code: err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: err?.message || '网络不可达',
    }
  } finally {
    clearTimeout(timer)
  }
}

export function authLogin(
  ctx: ApiClientContext,
  body: {
    identifier?: string
    accountId?: string
    email?: string
    phone?: string
    registerType?: 'email' | 'phone'
    nickname?: string
    password: string
    mode: 'login' | 'register'
  }
) {
  return apiRequest<{ ok: boolean; account?: any; offlineDevices?: any[]; code?: string; message?: string }>(
    ctx,
    API_PATHS.AUTH_LOGIN,
    { method: 'POST', body }
  )
}

export function authVerify(ctx: ApiClientContext) {
  return apiRequest<{ ok: boolean; account?: any; offlineDevices?: any[]; message?: string }>(
    ctx,
    API_PATHS.AUTH_VERIFY,
    { method: 'POST', body: { accountToken: ctx.accountToken || '' } }
  )
}

export function accountKick(ctx: ApiClientContext, body: { accountId?: string; targetClientId: string }) {
  return apiRequest<{ ok: boolean; kickedClientId?: string; message?: string }>(
    ctx,
    API_PATHS.ACCOUNT_KICK,
    {
      method: 'POST',
      body: { ...body, accountToken: ctx.accountToken || '' },
    }
  )
}

export function accountDeleteDevice(ctx: ApiClientContext, body: { accountId?: string; clientId: string }) {
  return apiRequest<{ ok: boolean; message?: string }>(ctx, API_PATHS.ACCOUNT_DEVICE, {
    method: 'DELETE',
    body: { ...body, accountToken: ctx.accountToken || '' },
  })
}

export function fetchHealth(ctx: ApiClientContext, timeoutMs = 4000) {
  return apiRequest<Record<string, any>>(ctx, API_PATHS.HEALTH, { method: 'GET', timeoutMs })
}

export function wakeOnLanDevice(ctx: ApiClientContext, body: { macAddress: string; clientId?: string }) {
  return apiRequest<{ ok: boolean; message?: string }>(ctx, API_PATHS.DEVICE_WOL, {
    method: 'POST',
    body,
  })
}

export function createSecondScreenSession(
  ctx: ApiClientContext,
  body: {
    token?: string
    hostClientId: string
    virtualDisplayId: number
    width: number
    height: number
    fps: number
    orientation?: string
  }
) {
  return apiRequest<{ ok: boolean; session?: Record<string, any>; message?: string }>(
    ctx,
    API_PATHS.SECOND_SCREEN_SESSION,
    { method: 'POST', body }
  )
}

export function deleteSecondScreenSession(ctx: ApiClientContext, token: string) {
  return apiRequest<{ ok: boolean }>(
    ctx,
    `${API_PATHS.SECOND_SCREEN_SESSION}?token=${encodeURIComponent(token)}`,
    { method: 'DELETE' }
  )
}
