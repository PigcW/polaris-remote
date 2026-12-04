/**
 * Parses comma- or newline-separated STUN/TURN URLs into deduplicated valid ICE URLs.
 */
export function parseRelayUrls(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\n,]+/)
  const seen = new Set()
  const out = []
  for (const raw of list) {
    const clean = String(raw || '').trim()
    if (!clean || !/^(turns?|stuns?):[^\s]+$/i.test(clean)) continue
    if (seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

/**
 * Normalizes a custom relay item into canonical structure or returns null if invalid.
 */
export function normalizeCustomRelayItem(item, index = 0) {
  if (!item || typeof item !== 'object') return null
  const urls = parseRelayUrls(item.urls ?? item.url)
  if (urls.length === 0) return null
  const hasTurn = urls.some((u) => /^turns?:/i.test(u))
  const defaultName = hasTurn ? `自定义 TURN 中继 #${index + 1}` : `自定义 STUN 节点 #${index + 1}`
  const id =
    typeof item.id === 'string' && item.id.trim()
      ? item.id.trim()
      : `custom_relay_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`
  return {
    id,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : defaultName,
    urls,
    username: typeof item.username === 'string' ? item.username.trim() : '',
    credential: typeof item.credential === 'string' ? item.credential.trim() : '',
    enabled: item.enabled !== false,
  }
}

/**
 * Parses pasted JSON from Cloudflare Realtime TURN / Metered / OpenRelay (`iceServers` object/array).
 */
export function parseCustomRelayImportJson(rawText) {
  const clean = String(rawText || '').trim()
  if (!clean) {
    return { ok: false, error: '请先粘贴第三方中继的 JSON 配置', items: [] }
  }
  let parsed
  try {
    parsed = JSON.parse(clean)
  } catch {
    return { ok: false, error: 'JSON 格式无效，请检查括号与引号是否完整', items: [] }
  }

  let rawEntries = []
  if (Array.isArray(parsed)) {
    rawEntries = parsed
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.iceServers)) {
      rawEntries = parsed.iceServers
    } else if (parsed.iceServers && typeof parsed.iceServers === 'object') {
      rawEntries = [parsed.iceServers]
    } else if (parsed.urls || parsed.url) {
      rawEntries = [parsed]
    }
  }

  const items = []
  for (let i = 0; i < rawEntries.length; i += 1) {
    const normalized = normalizeCustomRelayItem(rawEntries[i], i)
    if (normalized) items.push(normalized)
  }
  if (items.length === 0) {
    return {
      ok: false,
      error: '未识别到有效的 stun:/turn:/turns: 地址，请确认 JSON 包含 urls 字段',
      items: [],
    }
  }
  return { ok: true, items }
}

/**
 * Converts enabled custom relay entries into standard WebRTC RTCIceServer objects.
 */
export function toRtcIceServers(customRelays) {
  if (!Array.isArray(customRelays)) return []
  const out = []
  for (const item of customRelays) {
    if (!item || item.enabled === false) continue
    const urls = parseRelayUrls(item.urls)
    if (urls.length === 0) continue
    const server = {
      urls: urls.length === 1 ? urls[0] : urls,
    }
    if (item.username && String(item.username).trim()) {
      server.username = String(item.username).trim()
    }
    if (item.credential && String(item.credential).trim()) {
      server.credential = String(item.credential).trim()
    }
    out.push(server)
  }
  return out
}
