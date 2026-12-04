const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const CN_MOBILE_RE = /^1[3-9]\d{9}$/
const E164_RE = /^\+[1-9]\d{6,14}$/
const LEGACY_ID_RE = /^\d{4,12}$/

/**
 * Normalizes an email address to trimmed lowercase.
 */
export function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase()
}

/**
 * Validates standard email syntax and bounds length.
 */
export function isValidEmail(raw) {
  const email = normalizeEmail(raw)
  return Boolean(email && email.length <= 120 && EMAIL_RE.test(email))
}

/**
 * Normalizes mainland China phone numbers to 11 digits and international numbers to E.164 (+...).
 */
export function normalizePhone(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[\s\-().]/g, '')
  if (!cleaned) return ''
  if (cleaned.startsWith('+86')) {
    const rest = cleaned.slice(3)
    if (CN_MOBILE_RE.test(rest)) return rest
  }
  if (cleaned.startsWith('86') && cleaned.length === 13 && CN_MOBILE_RE.test(cleaned.slice(2))) {
    return cleaned.slice(2)
  }
  return cleaned
}

/**
 * Validates either an 11-digit mainland China phone number or an E.164 international phone number.
 */
export function isValidPhone(raw) {
  const phone = normalizePhone(raw)
  return CN_MOBILE_RE.test(phone) || E164_RE.test(phone)
}

/**
 * Masks a phone number for safe UI/API display while keeping pre-masked values intact.
 */
export function maskPhone(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.includes('*')) return trimmed
  const normalized = normalizePhone(trimmed)
  if (CN_MOBILE_RE.test(normalized)) {
    return `${normalized.slice(0, 3)}****${normalized.slice(-4)}`
  }
  if (normalized.length >= 7) {
    return `${normalized.slice(0, 4)}****${normalized.slice(-3)}`
  }
  return trimmed
}

/**
 * Parses and validates an account login/register identifier as email, phone, or legacy numeric ID.
 */
export function parseAccountIdentifier(raw, preferredType) {
  const input = String(raw || '').trim()
  if (preferredType === 'email') {
    if (isValidEmail(input)) {
      return { type: 'email', value: normalizeEmail(input) }
    }
    return { type: 'invalid', value: '', error: '请输入有效的邮箱地址' }
  }
  if (preferredType === 'phone') {
    if (isValidPhone(input)) {
      return { type: 'phone', value: normalizePhone(input) }
    }
    return { type: 'invalid', value: '', error: '请输入有效的 11 位手机号或国际区号手机号' }
  }

  if (input.includes('@')) {
    if (isValidEmail(input)) {
      return { type: 'email', value: normalizeEmail(input) }
    }
    return { type: 'invalid', value: '', error: '请输入有效的邮箱地址' }
  }

  if (isValidPhone(input)) {
    return { type: 'phone', value: normalizePhone(input) }
  }

  const digits = input.replace(/\s+/g, '')
  if (LEGACY_ID_RE.test(digits)) {
    return { type: 'legacy_id', value: digits }
  }

  return { type: 'invalid', value: '', error: '请输入有效的邮箱地址、手机号或账号 ID' }
}

/**
 * Formats an account profile for display, preferring email or masked phone over raw accountId.
 */
export function formatAccountDisplay(account) {
  if (!account) return ''
  const email = normalizeEmail(account.email)
  if (email) return email
  const phone = maskPhone(account.phone)
  if (phone) return phone
  const digits = String(account.accountId || '').replace(/\s+/g, '')
  return digits.replace(/(\d{3})(?=\d)/g, '$1 ')
}
