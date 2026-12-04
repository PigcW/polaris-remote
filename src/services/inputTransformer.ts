import { AppSettings, DeviceOS } from '../types/remote'
import { matchesShortcut } from '../utils/shortcutMatcher'

export interface NormalizedKeyEvent {
  code: string
  modifiers: string[]
  interceptLocal: boolean
}

function getLocalOs(): DeviceOS {
  if (typeof navigator === 'undefined') return 'macos'
  const plat = (navigator.platform || navigator.userAgent || '').toLowerCase()
  if (plat.includes('win')) return 'windows'
  if (plat.includes('mac')) return 'macos'
  return 'linux'
}

function mapModToken(target: 'Win' | 'Ctrl' | 'Alt'): string {
  if (target === 'Win') return 'meta'
  if (target === 'Alt') return 'alt'
  return 'ctrl'
}

/**
 * Mirrors UURemote InputManager cross-OS transformers:
 * MacToMacTransformer, MacToWindowsTransformer, WindowsToMacTransformer, WindowsToWindowsTransformer.
 */
export function transformKeyEvent(
  ev: KeyboardEvent,
  targetOs: DeviceOS,
  settings: AppSettings
): NormalizedKeyEvent {
  const localOs = getLocalOs()
  const rawMods: string[] = []
  if (ev.metaKey) rawMods.push('meta')
  if (ev.ctrlKey) rawMods.push('ctrl')
  if (ev.altKey) rawMods.push('alt')
  if (ev.shiftKey) rawMods.push('shift')

  const isLocalSpotlight = (ev.metaKey && ev.code === 'Space') || (ev.metaKey && ev.code === 'KeyQ')
  const isControllerPriority = settings.systemShortcutPriority === 'controller'

  // Preserve OS-critical local shortcuts if controller priority is set
  const matchedLocalCombo =
    isControllerPriority &&
    Array.isArray(settings.controllerOnlyShortcuts) &&
    settings.controllerOnlyShortcuts.some((combo) => matchesShortcut(ev, combo))

  if (isControllerPriority && (matchedLocalCombo || isLocalSpotlight)) {
    return { code: ev.code, modifiers: rawMods, interceptLocal: false }
  }

  let outCode = ev.code
  const outMods = new Set<string>()
  if (ev.shiftKey) outMods.add('shift')

  if (localOs === 'macos' && targetOs === 'windows') {
    // MacToWindowsTransformer
    if (ev.metaKey) outMods.add(mapModToken(settings.macToWinMapping.command))
    if (ev.altKey) outMods.add(mapModToken(settings.macToWinMapping.option))
    if (ev.ctrlKey) outMods.add(mapModToken(settings.macToWinMapping.control))
    if (ev.code === 'Backspace' && settings.macToWinMapping.deleteKey === 'Delete') {
      outCode = 'Delete'
    }
  } else if (localOs === 'windows' && targetOs === 'macos') {
    // WindowsToMacTransformer
    if (ev.metaKey) outMods.add('meta')
    if (ev.ctrlKey) outMods.add('meta')
    if (ev.altKey) outMods.add('alt')
  } else {
    // MacToMacTransformer / WindowsToWindowsTransformer
    for (const m of rawMods) outMods.add(m)
  }

  return {
    code: outCode,
    modifiers: Array.from(outMods),
    interceptLocal: true,
  }
}

export function clampNormalizedPoint(nx: number, ny: number): { nx: number; ny: number } {
  return {
    nx: Math.min(1, Math.max(0, Number.isFinite(nx) ? nx : 0.5)),
    ny: Math.min(1, Math.max(0, Number.isFinite(ny) ? ny : 0.5)),
  }
}

/**
 * Snap pointer normalized coordinates within `thresholdPx` of any display edge
 * strictly to `0` or `1` so Dock auto-hide, Menu Bar, and Hot Corners trigger reliably.
 */
export function applyEdgeSnap(
  nx: number,
  ny: number,
  rectWidth: number,
  rectHeight: number,
  thresholdPx = 2
): { nx: number; ny: number } {
  const clamped = clampNormalizedPoint(nx, ny)
  const w = Number.isFinite(rectWidth) && rectWidth > 0 ? rectWidth : 0
  const h = Number.isFinite(rectHeight) && rectHeight > 0 ? rectHeight : 0
  let snappedX = clamped.nx
  let snappedY = clamped.ny
  if (w > 0) {
    const tolX = thresholdPx / w
    if (snappedX <= tolX) snappedX = 0
    else if (snappedX >= 1 - tolX) snappedX = 1
  }
  if (h > 0) {
    const tolY = thresholdPx / h
    if (snappedY <= tolY) snappedY = 0
    else if (snappedY >= 1 - tolY) snappedY = 1
  }
  return { nx: snappedX, ny: snappedY }
}
