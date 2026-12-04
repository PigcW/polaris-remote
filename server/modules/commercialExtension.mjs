import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DEFAULT_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * Default no-op auth adapter used when running the open-source community edition
 * without private/commercial/authService.mjs.
 */
export function createCommunityAuthAdapter({ sendHttpJson } = {}) {
  return {
    enabled: false,
    extractAccountToken: () => '',
    verifyAccountToken: () => null,
    resolveVerifiedAccountId: () => '',
    recordBoundDevice: () => {},
    getOfflineDevicesForAccount: () => [],
    getDbStats: () => null,
    handleAuthHttpRoutes: async (_req, res, pathname) => {
      if (pathname.startsWith('/api/v1/auth/') || pathname.startsWith('/api/v1/account/')) {
        if (typeof sendHttpJson === 'function') {
          sendHttpJson(res, 501, {
            ok: false,
            code: 'COMMUNITY_EDITION',
            message: '开源社区版不包含账号登录体系，请直接使用设备码/验证码或局域网直连',
          })
        }
        return true
      }
      return false
    },
  }
}

/**
 * Default no-op community extension used when private commercial modules are absent.
 */
export function createCommunityExtension({ authDeps } = {}) {
  return {
    enabled: false,
    edition: 'community',
    authEnabled: false,
    authService: createCommunityAuthAdapter(authDeps),
    getMetadata: () => ({ edition: 'community', authEnabled: false, features: [] }),
    handleHttpRoutes: async () => false,
    resolveExtraIceRelays: async () => [],
  }
}

/**
 * Loads optional private commercial extension when present outside the public open-source distribution.
 * Falls back cleanly to community mode without errors when private/commercial/index.mjs does not exist.
 */
export async function loadCommercialExtension({ rootDir = DEFAULT_ROOT_DIR, modulePath = '', authDeps = null } = {}) {
  const base = createCommunityExtension({ authDeps })
  const resolvedRoot = path.resolve(rootDir || DEFAULT_ROOT_DIR)
  const targetPath = path.resolve(
    modulePath ||
      process.env.POLARIS_COMMERCIAL_MODULE ||
      path.join(resolvedRoot, 'private', 'commercial', 'index.mjs')
  )

  if (!fs.existsSync(targetPath)) {
    return base
  }

  try {
    const mod = await import(pathToFileURL(targetPath).href)
    const factory = mod.createCommercialExtension || mod.default
    if (typeof factory !== 'function') {
      return base
    }
    const ext = await factory({ rootDir: resolvedRoot, authDeps })
    if (!ext || typeof ext !== 'object') {
      return base
    }
    const authService = ext.authService || base.authService
    const authEnabled = Boolean(ext.authEnabled && ext.authService)
    return {
      ...base,
      ...ext,
      enabled: ext.enabled !== false,
      edition: String(ext.edition || 'commercial'),
      authEnabled,
      authService,
    }
  } catch (err) {
    console.warn(`[CommercialExtension] Failed to load private module cleanly, using community mode: ${err?.message || err}`)
    return base
  }
}
