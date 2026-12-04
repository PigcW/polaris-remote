import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DEFAULT_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * Default no-op community extension used when private commercial modules are absent.
 */
export function createCommunityExtension() {
  return {
    enabled: false,
    edition: 'community',
    getMetadata: () => ({ edition: 'community', features: [] }),
    handleHttpRoutes: async () => false,
    resolveExtraIceRelays: async () => [],
  }
}

/**
 * Loads optional private commercial extension when present outside the public open-source distribution.
 * Falls back cleanly to community mode without errors when private/commercial/index.mjs does not exist.
 */
export async function loadCommercialExtension({ rootDir = DEFAULT_ROOT_DIR, modulePath = '' } = {}) {
  const base = createCommunityExtension()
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
    const ext = await factory({ rootDir: resolvedRoot })
    if (!ext || typeof ext !== 'object') {
      return base
    }
    return {
      ...base,
      ...ext,
      enabled: ext.enabled !== false,
      edition: String(ext.edition || 'commercial'),
    }
  } catch (err) {
    console.warn(`[CommercialExtension] Failed to load private module cleanly, using community mode: ${err?.message || err}`)
    return base
  }
}
