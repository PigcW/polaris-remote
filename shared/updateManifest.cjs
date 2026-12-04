const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function readBuildReleaseConfig() {
  try {
    const cfgPath = path.join(__dirname, '..', 'config', 'release-build.json')
    if (!fs.existsSync(cfgPath)) return {}
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const BUILD_CFG = readBuildReleaseConfig()
const UPDATE_SIGNATURE_TAG = 'polaris-update-v1'
const PRODUCTION_UPDATE_ED25519_PUBKEY_HEX = String(
  process.env.POLARIS_UPDATE_PUBKEY_HEX || BUILD_CFG.updatePublicKeyHex || ''
)
  .trim()
  .toLowerCase()
const POLARIS_BUNDLE_ID = 'com.polaris.remote'
const POLARIS_TEAM_ID = String(process.env.POLARIS_TEAM_ID || BUILD_CFG.teamId || '').trim()

const SPKI_PREFIX_HEX = '302a300506032b6570032100'
const MAX_RELEASE_NOTES_LENGTH = 4000

/** Validates strict X.Y.Z semver strings. */
function isValidVersion(v) {
  return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v.trim())
}

/** Compares two X.Y.Z semver strings numerically, returning -1, 0, or 1. */
function compareVersions(a, b) {
  if (!isValidVersion(a) || !isValidVersion(b)) return 0
  const pa = a.trim().split('.').map(Number)
  const pb = b.trim().split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

/** Validates lowercase/uppercase 64-character SHA-256 hex digest. */
function isValidSha256Hex(h) {
  return typeof h === 'string' && /^[a-f0-9]{64}$/i.test(h.trim())
}

/** Ensures download URLs use HTTPS (or HTTP in explicit test mode) without embedded credentials. */
function isSafeHttpsUrl(u, { allowHttpForTests = false } = {}) {
  if (typeof u !== 'string' || !u.trim()) return false
  try {
    const parsed = new URL(u.trim())
    const protocolOk =
      parsed.protocol === 'https:' || (Boolean(allowHttpForTests) && parsed.protocol === 'http:')
    if (!protocolOk) return false
    if (parsed.username || parsed.password) return false
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === '/') return false
    return true
  } catch {
    return false
  }
}

/** Serializes the canonical payload array signed by Ed25519. */
function canonicalUpdateString(payload) {
  return JSON.stringify([
    UPDATE_SIGNATURE_TAG,
    'update',
    payload.latestVersion,
    payload.minSupportedVersion,
    payload.releaseNotes,
    payload.downloadUrl,
    payload.dmgSha256,
    payload.publishedAt,
  ])
}

/** Derives the raw 32-byte Ed25519 public key hex from a PEM private key. */
function deriveEd25519PublicKeyHex(privateKeyPem) {
  const priv = crypto.createPrivateKey(String(privateKeyPem || ''))
  const pubDer = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' })
  if (pubDer.length !== 44 || pubDer.subarray(0, 12).toString('hex') !== SPKI_PREFIX_HEX) {
    throw new Error('Unsupported Ed25519 SPKI layout')
  }
  return pubDer.subarray(12).toString('hex').toLowerCase()
}

/** Reconstructs a Node KeyObject from a 64-hex raw Ed25519 public key. */
function buildPublicKeyFromHex(hex) {
  const clean = String(hex || '').trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(clean)) {
    throw new Error('Invalid Ed25519 public key hex')
  }
  const der = Buffer.concat([Buffer.from(SPKI_PREFIX_HEX, 'hex'), Buffer.from(clean, 'hex')])
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' })
}

/** Validates and normalizes an unsigned update payload object. */
function validateUpdatePayload(payload, { allowHttpForTests = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid-payload' }
  }
  if (payload.purpose !== 'update') {
    return { ok: false, reason: 'invalid-purpose' }
  }
  const latestVersion = typeof payload.latestVersion === 'string' ? payload.latestVersion.trim() : ''
  const minSupportedVersion =
    typeof payload.minSupportedVersion === 'string' ? payload.minSupportedVersion.trim() : ''
  if (!isValidVersion(latestVersion) || !isValidVersion(minSupportedVersion)) {
    return { ok: false, reason: 'invalid-version' }
  }
  if (compareVersions(minSupportedVersion, latestVersion) > 0) {
    return { ok: false, reason: 'min-exceeds-latest' }
  }
  if (typeof payload.releaseNotes !== 'string') {
    return { ok: false, reason: 'invalid-release-notes' }
  }
  const releaseNotes = payload.releaseNotes.trim()
  if (releaseNotes.length > MAX_RELEASE_NOTES_LENGTH) {
    return { ok: false, reason: 'release-notes-too-long' }
  }
  const downloadUrl = typeof payload.downloadUrl === 'string' ? payload.downloadUrl.trim() : ''
  if (!isSafeHttpsUrl(downloadUrl, { allowHttpForTests })) {
    return { ok: false, reason: 'unsafe-download-url' }
  }
  const dmgSha256 = typeof payload.dmgSha256 === 'string' ? payload.dmgSha256.trim().toLowerCase() : ''
  if (!isValidSha256Hex(dmgSha256)) {
    return { ok: false, reason: 'invalid-sha256' }
  }
  const publishedAt = Number(payload.publishedAt)
  if (!Number.isSafeInteger(publishedAt) || publishedAt <= 0) {
    return { ok: false, reason: 'invalid-published-at' }
  }
  return {
    ok: true,
    payload: {
      purpose: 'update',
      latestVersion,
      minSupportedVersion,
      releaseNotes,
      downloadUrl,
      dmgSha256,
      publishedAt,
    },
  }
}

/** Signs a validated update manifest payload with an Ed25519 private key PEM. */
function signUpdateManifest(payload, privateKeyPem, opts = {}) {
  const checked = validateUpdatePayload(payload, opts)
  if (!checked.ok) {
    throw new Error(`Invalid update payload: ${checked.reason}`)
  }
  const privKey = crypto.createPrivateKey(String(privateKeyPem || ''))
  const msg = Buffer.from(canonicalUpdateString(checked.payload), 'utf8')
  const sig = crypto.sign(null, msg, privKey)
  return {
    schema: 1,
    payload: checked.payload,
    signature: sig.toString('hex').toLowerCase(),
  }
}

/** Fail-closed Ed25519 signature and schema verification for an update manifest. */
function verifyUpdateManifest(manifest, opts = {}) {
  const pubHex = String(opts.publicKeyHex ?? PRODUCTION_UPDATE_ED25519_PUBKEY_HEX)
    .trim()
    .toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(pubHex)) {
    return { ok: false, reason: 'missing-public-key' }
  }
  if (!manifest || typeof manifest !== 'object' || Number(manifest.schema) !== 1) {
    return { ok: false, reason: 'invalid-schema' }
  }
  const sigHex = typeof manifest.signature === 'string' ? manifest.signature.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{128}$/.test(sigHex)) {
    return { ok: false, reason: 'invalid-signature-format' }
  }
  const checked = validateUpdatePayload(manifest.payload, opts)
  if (!checked.ok) {
    return { ok: false, reason: checked.reason }
  }
  let pubKeyObj
  try {
    pubKeyObj = buildPublicKeyFromHex(pubHex)
  } catch {
    return { ok: false, reason: 'invalid-public-key' }
  }
  const msg = Buffer.from(canonicalUpdateString(checked.payload), 'utf8')
  let sigOk = false
  try {
    sigOk = crypto.verify(null, msg, pubKeyObj, Buffer.from(sigHex, 'hex'))
  } catch {
    sigOk = false
  }
  if (!sigOk) {
    return { ok: false, reason: 'bad-signature' }
  }
  return {
    ok: true,
    payload: checked.payload,
    signature: sigHex,
  }
}

module.exports = {
  UPDATE_SIGNATURE_TAG,
  PRODUCTION_UPDATE_ED25519_PUBKEY_HEX,
  POLARIS_BUNDLE_ID,
  POLARIS_TEAM_ID,
  isValidVersion,
  compareVersions,
  isValidSha256Hex,
  isSafeHttpsUrl,
  canonicalUpdateString,
  deriveEd25519PublicKeyHex,
  buildPublicKeyFromHex,
  validateUpdatePayload,
  signUpdateManifest,
  verifyUpdateManifest,
}
