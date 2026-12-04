/**
 * Filters WebRTC ICE candidates:
 * - Blocks Clash/TUN Fake-IP (198.18/19), IPv4 link-local (169.254.x.x),
 *   and IPv6 loopback/link-local/ULA (::1, fe80:, fc/fd) on WAN.
 * - Allows global unicast IPv6 (2xxx/3xxx) and Tailscale/EasyTier CGNAT (100.64.0.0/10)
 *   on WAN so dual-stack & mesh VPN P2P direct works with zero relay traffic.
 */
export function isAllowedCandidateLine(candLine, lanOnly = false) {
  if (!candLine) return true
  const raw = candLine.startsWith('a=') ? candLine.slice(2) : candLine
  const parts = raw.trim().split(/\s+/)
  if (parts.length < 8) return false
  const ip = String(parts[4] || '').trim()
  const lowerIp = ip.toLowerCase()
  const typIdx = parts.indexOf('typ')
  const candType = typIdx >= 0 ? parts[typIdx + 1] : ''

  if (
    lowerIp.startsWith('198.18.') ||
    lowerIp.startsWith('198.19.') ||
    lowerIp.startsWith('169.254.')
  ) {
    return false
  }

  if (lowerIp.includes(':')) {
    // Allow only global unicast IPv6 (2000::/3 -> starts with 2 or 3) on non-LAN WAN connections
    if (lanOnly) return false
    if (
      lowerIp === '::1' ||
      lowerIp.startsWith('fe80:') ||
      lowerIp.startsWith('fc') ||
      lowerIp.startsWith('fd')
    ) {
      return false
    }
    return /^[23][0-9a-f]{0,3}:/i.test(lowerIp)
  }

  // Allow 100.64.0.0/10 (Tailscale / EasyTier mesh), block non-mesh 100.x
  if (lowerIp.startsWith('100.')) {
    if (lanOnly) return false
    const second = Number(lowerIp.split('.')[1])
    if (!Number.isInteger(second) || second < 64 || second > 127) {
      return false
    }
    return true
  }

  if (!lanOnly) return true
  if (candType !== 'host') return false
  if (lowerIp === '127.0.0.1') return true
  if (/^192\.168\.\d+\.\d+$/.test(lowerIp)) return true
  if (/^10\.\d+\.\d+\.\d+$/.test(lowerIp)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(lowerIp)) return true
  if (/^[a-z0-9-]+\.local$/i.test(lowerIp)) return true
  return false
}
