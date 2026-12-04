const MODIFIER_ALIASES: Record<string, 'meta' | 'ctrl' | 'alt' | 'shift' | 'cmdOrCtrl'> = {
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  super: 'meta',
  win: 'meta',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  opt: 'alt',
  option: 'alt',
  shift: 'shift',
  commandorcontrol: 'cmdOrCtrl',
  cmdorctrl: 'cmdOrCtrl',
}

const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  escape: 'escape',
  del: 'delete',
  delete: 'delete',
  backspace: 'backspace',
  return: 'enter',
  enter: 'enter',
  space: ' ',
  spacebar: ' ',
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  tab: 'tab',
}

function normalizeEventKey(e: KeyboardEvent): string[] {
  const candidates = new Set<string>()
  const k = String(e.key || '').toLowerCase()
  if (k) candidates.add(k)
  const c = String(e.code || '').toLowerCase()
  if (c.startsWith('key') && c.length === 4) {
    candidates.add(c.slice(3))
  } else if (c.startsWith('digit') && c.length === 6) {
    candidates.add(c.slice(5))
  } else if (c === 'space') {
    candidates.add(' ')
    candidates.add('space')
  } else if (c) {
    candidates.add(c)
  }
  return Array.from(candidates)
}

export function matchesShortcut(e: KeyboardEvent, shortcutStr?: string): boolean {
  const raw = String(shortcutStr || '').trim()
  if (!raw) return false
  const parts = raw
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  if (parts.length === 0) return false

  let reqMeta = false
  let reqCtrl = false
  let reqAlt = false
  let reqShift = false
  let reqCmdOrCtrl = false
  const nonModParts: string[] = []

  for (const part of parts) {
    const mod = MODIFIER_ALIASES[part]
    if (mod === 'meta') reqMeta = true
    else if (mod === 'ctrl') reqCtrl = true
    else if (mod === 'alt') reqAlt = true
    else if (mod === 'shift') reqShift = true
    else if (mod === 'cmdOrCtrl') reqCmdOrCtrl = true
    else nonModParts.push(KEY_ALIASES[part] || part)
  }

  if (nonModParts.length !== 1) return false
  const targetKey = nonModParts[0]

  if (reqCmdOrCtrl) {
    if (!e.metaKey && !e.ctrlKey) return false
  } else {
    if (e.metaKey !== reqMeta) return false
    if (e.ctrlKey !== reqCtrl) return false
  }
  if (e.altKey !== reqAlt) return false
  if (e.shiftKey !== reqShift) return false

  const eventKeys = normalizeEventKey(e)
  return eventKeys.includes(targetKey)
}

export function toElectronAccelerator(shortcutStr?: string): string {
  const raw = String(shortcutStr || '').trim()
  if (!raw) return 'CommandOrControl+Alt+P'
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)

  const mapped = parts.map((part) => {
    const low = part.toLowerCase()
    if (low === 'cmd' || low === 'command' || low === 'meta' || low === 'super') return 'Command'
    if (low === 'ctrl' || low === 'control') return 'Control'
    if (low === 'alt' || low === 'opt' || low === 'option') return 'Alt'
    if (low === 'shift') return 'Shift'
    if (low === 'commandorcontrol' || low === 'cmdorctrl') return 'CommandOrControl'
    if (low === 'esc') return 'Escape'
    if (low === 'del') return 'Delete'
    if (low.length === 1) return low.toUpperCase()
    return part
  })
  return mapped.join('+')
}
