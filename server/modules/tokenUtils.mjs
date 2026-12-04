import crypto from 'node:crypto'

/**
 * Constant-time string comparison for bearer tokens.
 */
export function safeTokenEquals(a, b) {
  const sA = String(a || '')
  const sB = String(b || '')
  if (!sA || !sB || sA.length !== sB.length) return false
  return crypto.timingSafeEqual(Buffer.from(sA), Buffer.from(sB))
}
