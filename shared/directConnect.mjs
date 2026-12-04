const KIND_PRIORITY = { mesh: 0, lan: 1, ipv6: 2 }

function isCgnat100(ip) {
  const parts = ip.split('.').map((n) => Number(n))
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
}

function isRfc1918(ip) {
  const parts = ip.split('.').map((n) => Number(n))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  if (parts[0] === 192 && parts[1] === 168) return true
  if (parts[0] === 10) return true
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
  return false
}

function isMeshIfaceName(ifaceName = '') {
  return /^(utun|tailscale|zt|wg|easytier|tun)/i.test(String(ifaceName || '').trim())
}

/**
 * Classifies an IP address + interface name into `mesh`, `lan`, or `ipv6`,
 * filtering out loopback, Fake-IP (198.18/19), link-local, and non-mesh ULAs.
 */
export function classifyDirectIp(address, ifaceName = '') {
  const clean = String(address || '').split('%')[0].replace(/^\[|\]$/g, '').trim()
  if (!clean) return null

  const lower = clean.toLowerCase()
  const meshIface = isMeshIfaceName(ifaceName)

  if (lower.includes(':')) {
    if (lower === '::1' || lower.startsWith('fe80:')) return null
    if (/^[23][0-9a-f]{3}:/i.test(lower)) {
      return { kind: 'ipv6', label: 'IPv6 直连', host: clean }
    }
    if ((lower.startsWith('fc') || lower.startsWith('fd')) && (meshIface || lower.startsWith('fd7a:115c:a1e0:'))) {
      return { kind: 'mesh', label: '组网 IPv6 (Tailscale)', host: clean }
    }
    return null
  }

  if (lower.startsWith('127.') || lower.startsWith('169.254.') || lower.startsWith('198.18.') || lower.startsWith('198.19.')) {
    return null
  }
  if (isCgnat100(clean)) {
    return { kind: 'mesh', label: 'Tailscale / EasyTier 组网', host: clean }
  }
  if (isRfc1918(clean)) {
    if (meshIface) {
      return { kind: 'mesh', label: '虚拟组网穿透', host: clean }
    }
    return { kind: 'lan', label: '局域网 LAN', host: clean }
  }
  return null
}

function resolveNetworkInterfaces(interfaces = null) {
  if (interfaces && typeof interfaces === 'object') return interfaces
  try {
    if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
      const osMod = process.getBuiltinModule('node:os')
      if (osMod?.networkInterfaces) return osMod.networkInterfaces()
    }
  } catch {
    // ignore in browser contexts
  }
  return {}
}

/**
 * Collects ranked zero-server WebSocket endpoints (mesh -> LAN -> Global IPv6).
 */
export function collectDirectConnectEndpoints({ port = 9446, interfaces = null } = {}) {
  const resolvedPort = Math.max(1, Math.min(65535, Number(port) || 9446))
  const ifaces = resolveNetworkInterfaces(interfaces)
  const seen = new Set()
  const out = []

  for (const [ifaceName, entries] of Object.entries(ifaces || {})) {
    for (const info of entries || []) {
      if (!info || info.internal) continue
      const cls = classifyDirectIp(info.address, ifaceName)
      if (!cls) continue
      const formattedHost = cls.host.includes(':') ? `[${cls.host}]` : cls.host
      const wsUrl = `ws://${formattedHost}:${resolvedPort}`
      if (seen.has(wsUrl)) continue
      seen.add(wsUrl)
      out.push({
        kind: cls.kind,
        label: cls.label,
        host: cls.host,
        port: resolvedPort,
        wsUrl,
        iface: ifaceName,
      })
    }
  }

  out.sort((a, b) => {
    const pa = KIND_PRIORITY[a.kind] ?? 9
    const pb = KIND_PRIORITY[b.kind] ?? 9
    if (pa !== pb) return pa - pb
    if (a.kind === 'lan' && b.kind === 'lan') {
      const a192 = a.host.startsWith('192.168.') ? 0 : 1
      const b192 = b.host.startsWith('192.168.') ? 0 : 1
      if (a192 !== b192) return a192 - b192
    }
    return a.wsUrl.localeCompare(b.wsUrl)
  })
  return out
}

/**
 * Builds a shareable zero-server direct connection URI (`polaris://connect?...`).
 */
export function buildDirectConnectUri({
  wsUrl = '',
  host = '',
  port = 9446,
  codeId = '',
  assistCode = '',
  publicKeyHex = '',
  fingerprint = '',
  name = '',
} = {}) {
  let resolvedHost = String(host || '').replace(/^\[|\]$/g, '').trim()
  let resolvedPort = Math.max(1, Math.min(65535, Number(port) || 9446))
  if (wsUrl) {
    try {
      const parsed = new URL(wsUrl)
      resolvedHost = parsed.hostname.replace(/^\[|\]$/g, '')
      resolvedPort = Number(parsed.port || resolvedPort)
    } catch {
      // fall through
    }
  }
  if (!resolvedHost) return ''
  const params = new URLSearchParams()
  params.set('host', resolvedHost)
  params.set('port', String(resolvedPort))
  const cleanCodeId = String(codeId || '').replace(/\s+/g, '')
  if (cleanCodeId) params.set('id', cleanCodeId)
  if (assistCode) params.set('code', String(assistCode).trim().toUpperCase())
  if (fingerprint) params.set('fp', String(fingerprint).trim())
  if (publicKeyHex) params.set('pk', String(publicKeyHex).trim().toLowerCase())
  if (name) params.set('name', String(name).trim())
  return `polaris://connect?${params.toString()}`
}

/**
 * Parses `polaris://...`, `ws(s)://...`, `<ipv4>:<port>`, or `[<ipv6>]:<port>` into a direct connection spec.
 */
export function parseDirectConnectUri(raw) {
  const input = String(raw || '').trim()
  if (!input) return { ok: false }

  try {
    if (/^polaris:\/\//i.test(input)) {
      const u = new URL(input)
      const qHost = String(u.searchParams.get('host') || '').replace(/^\[|\]$/g, '').trim()
      const pHost = String(u.hostname || '').replace(/^\[|\]$/g, '').trim()
      const host = qHost || (pHost && pHost !== 'connect' ? pHost : '')
      if (!host) return { ok: false }
      const port = Number(u.searchParams.get('port') || u.port || 9446) || 9446
      const scheme = String(u.searchParams.get('scheme') || 'ws').toLowerCase() === 'wss' ? 'wss' : 'ws'
      const formattedHost = host.includes(':') ? `[${host}]` : host
      return {
        ok: true,
        wsUrl: `${scheme}://${formattedHost}:${port}`,
        host,
        port,
        ...(u.searchParams.get('id') ? { codeId: String(u.searchParams.get('id')).replace(/\s+/g, '') } : {}),
        ...(u.searchParams.get('code') ? { assistCode: String(u.searchParams.get('code')).trim().toUpperCase() } : {}),
        ...(u.searchParams.get('pk') ? { publicKeyHex: String(u.searchParams.get('pk')).trim().toLowerCase() } : {}),
        ...(u.searchParams.get('fp') ? { fingerprint: String(u.searchParams.get('fp')).trim() } : {}),
        ...(u.searchParams.get('name') ? { name: String(u.searchParams.get('name')).trim() } : {}),
      }
    }

    if (/^wss?:\/\//i.test(input)) {
      const u = new URL(input)
      if (!u.hostname) return { ok: false }
      const host = u.hostname.replace(/^\[|\]$/g, '')
      const port = Number(u.port || (u.protocol === 'wss:' ? 443 : 9446))
      const formattedHost = host.includes(':') ? `[${host}]` : host
      return {
        ok: true,
        wsUrl: `${u.protocol}//${formattedHost}${u.port ? `:${u.port}` : ''}${u.pathname && u.pathname !== '/' ? u.pathname : ''}`,
        host,
        port,
      }
    }

    const v6Match = input.match(/^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/)
    if (v6Match) {
      const host = v6Match[1]
      const port = Number(v6Match[2] || 9446)
      if (port < 1 || port > 65535) return { ok: false }
      return { ok: true, wsUrl: `ws://[${host}]:${port}`, host, port }
    }

    const v4Match = input.match(/^((?:\d{1,3}\.){3}\d{1,3})(?::(\d{1,5}))?$/)
    if (v4Match) {
      const host = v4Match[1]
      const octets = host.split('.').map(Number)
      if (octets.some((n) => n < 0 || n > 255)) return { ok: false }
      const port = Number(v4Match[2] || 9446)
      if (port < 1 || port > 65535) return { ok: false }
      return { ok: true, wsUrl: `ws://${host}:${port}`, host, port }
    }
  } catch {
    return { ok: false }
  }

  return { ok: false }
}
