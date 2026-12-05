import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decryptSecret as defaultDecryptSecret, encryptSecret as defaultEncryptSecret } from './configStore.mjs'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

function resolveBaseDir(baseDir = '') {
  return path.resolve(baseDir || process.env.EASYREMOTE_HOME || path.join(os.homedir(), '.easyremote'))
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => canonicalStringify(v)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`
}

function signEd25519Payload(payload, privateKeyPem) {
  const keyObj = crypto.createPrivateKey(String(privateKeyPem || ''))
  return crypto.sign(null, Buffer.from(canonicalStringify(payload), 'utf8'), keyObj).toString('hex').toLowerCase()
}

function verifyEd25519Payload(payload, signatureHex, publicKeyHex) {
  const cleanPub = normalizePublicKeyHex(publicKeyHex)
  if (!cleanPub) return { ok: false, reason: 'invalid-public-key' }
  const cleanSig = String(signatureHex || '').trim().toLowerCase()
  if (!/^[a-f0-9]{128}$/.test(cleanSig)) return { ok: false, reason: 'invalid-signature-format' }
  try {
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(cleanPub, 'hex')])
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' })
    const valid = crypto.verify(null, Buffer.from(canonicalStringify(payload), 'utf8'), keyObj, Buffer.from(cleanSig, 'hex'))
    return valid ? { ok: true } : { ok: false, reason: 'bad-signature' }
  } catch {
    return { ok: false, reason: 'verify-error' }
  }
}

export function normalizePublicKeyHex(publicKeyHex) {
  const clean = String(publicKeyHex || '').trim().toLowerCase()
  return /^[a-f0-9]{64}$/.test(clean) ? clean : ''
}

/**
 * Formats a 32-byte Ed25519 public key hex string as a human-verifiable POLARIS fingerprint.
 */
export function computePublicKeyFingerprint(publicKeyHex) {
  const clean = normalizePublicKeyHex(publicKeyHex)
  if (!clean) return ''
  const digest = crypto
    .createHash('sha256')
    .update(Buffer.from(clean, 'hex'))
    .digest('hex')
    .toUpperCase()
    .slice(0, 16)
  return `POLARIS-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`
}

/**
 * Computes deterministic workspace identifier from a Root CA Ed25519 public key.
 */
export function computeWorkspaceId(rootPublicKeyHex) {
  const clean = normalizePublicKeyHex(rootPublicKeyHex)
  if (!clean) return ''
  return `ws_${crypto.createHash('sha256').update(Buffer.from(clean, 'hex')).digest('hex').slice(0, 12)}`
}

/**
 * Generates a fresh Ed25519 identity keypair for zero-server device authentication.
 */
export function generateDeviceIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const rawPub = spki.subarray(spki.length - 32)
  const publicKeyHex = rawPub.toString('hex').toLowerCase()
  return {
    publicKeyHex,
    privateKeyPem,
    fingerprint: computePublicKeyFingerprint(publicKeyHex),
  }
}

/**
 * Loads or generates and persists the local encrypted Ed25519 device identity.
 */
export function loadOrCreateDeviceIdentity({
  baseDir = '',
  encryptSecret = defaultEncryptSecret,
  decryptSecret = defaultDecryptSecret,
} = {}) {
  const dir = resolveBaseDir(baseDir)
  const identityPath = path.join(dir, 'device-identity.json')
  const existing = readJsonSafe(identityPath, null)

  if (existing && typeof existing === 'object') {
    const publicKeyHex = normalizePublicKeyHex(existing.publicKeyHex)
    const encPriv = String(existing.privateKeyEncrypted || '').trim()
    if (publicKeyHex && encPriv) {
      const privateKeyPem = typeof decryptSecret === 'function' ? decryptSecret(encPriv) : encPriv
      if (privateKeyPem && privateKeyPem.includes('BEGIN PRIVATE KEY')) {
        return {
          publicKeyHex,
          privateKeyPem,
          fingerprint: computePublicKeyFingerprint(publicKeyHex),
          createdAt: Number(existing.createdAt) || Date.now(),
        }
      }
    }
  }

  const generated = generateDeviceIdentity()
  const createdAt = Date.now()
  const privateKeyEncrypted =
    typeof encryptSecret === 'function' ? encryptSecret(generated.privateKeyPem) : generated.privateKeyPem
  writeJsonAtomic(identityPath, {
    schema: 1,
    publicKeyHex: generated.publicKeyHex,
    fingerprint: generated.fingerprint,
    privateKeyEncrypted,
    createdAt,
  })
  return {
    ...generated,
    createdAt,
  }
}

/**
 * Builds deterministic canonical payload bytes for peer challenge signing/verification.
 */
export function buildPeerChallengePayload({ sessionId = '', fromClientId = '', targetClientId = '', timestampMs = 0 }) {
  return Buffer.from(
    `polaris-peer-auth-v1\n${String(sessionId)}\n${String(fromClientId)}\n${String(targetClientId)}\n${Number(timestampMs) || 0}`,
    'utf8'
  )
}

/**
 * Signs an outgoing remote session request challenge using the local Ed25519 private key.
 */
export function signPeerChallenge({
  privateKeyPem,
  sessionId,
  fromClientId,
  targetClientId,
  timestampMs = Date.now(),
}) {
  const payload = buildPeerChallengePayload({ sessionId, fromClientId, targetClientId, timestampMs })
  const keyObj = crypto.createPrivateKey(String(privateKeyPem || ''))
  const signatureHex = crypto.sign(null, payload, keyObj).toString('hex').toLowerCase()
  return {
    signatureHex,
    timestampMs,
  }
}

/**
 * Verifies an incoming Ed25519 peer challenge signature and checks timestamp skew bounds.
 */
export function verifyPeerChallenge({
  publicKeyHex,
  signatureHex,
  sessionId,
  fromClientId,
  targetClientId,
  timestampMs,
  nowMs = Date.now(),
  maxSkewMs = 120_000,
}) {
  const cleanPub = normalizePublicKeyHex(publicKeyHex)
  if (!cleanPub) return { ok: false, reason: 'invalid-public-key' }

  const cleanSig = String(signatureHex || '').trim().toLowerCase()
  if (!/^[a-f0-9]{128}$/.test(cleanSig)) return { ok: false, reason: 'invalid-signature-format' }

  const ts = Number(timestampMs)
  if (!Number.isFinite(ts) || Math.abs(Number(nowMs) - ts) > maxSkewMs) {
    return { ok: false, reason: 'timestamp-expired' }
  }

  try {
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(cleanPub, 'hex')])
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' })
    const payload = buildPeerChallengePayload({ sessionId, fromClientId, targetClientId, timestampMs: ts })
    const valid = crypto.verify(null, payload, keyObj, Buffer.from(cleanSig, 'hex'))
    if (!valid) return { ok: false, reason: 'bad-signature' }
    return { ok: true, fingerprint: computePublicKeyFingerprint(cleanPub) }
  } catch {
    return { ok: false, reason: 'verify-error' }
  }
}

function getTrustedPeersPath(baseDir = '') {
  return path.join(resolveBaseDir(baseDir), 'trusted-peers.json')
}

function readTrustedPeersDoc(baseDir = '') {
  const raw = readJsonSafe(getTrustedPeersPath(baseDir), null)
  const peers = Array.isArray(raw?.peers) ? raw.peers : []
  return peers
    .map((p) => {
      const pk = normalizePublicKeyHex(p?.publicKeyHex)
      if (!pk) return null
      return {
        publicKeyHex: pk,
        fingerprint: String(p.fingerprint || computePublicKeyFingerprint(pk)),
        name: String(p.name || 'Polaris Peer'),
        os: String(p.os || 'unknown'),
        codeId: String(p.codeId || ''),
        directUrl: String(p.directUrl || ''),
        trustedAt: Number(p.trustedAt) || Date.now(),
        lastSeenAt: Number(p.lastSeenAt) || Number(p.trustedAt) || Date.now(),
      }
    })
    .filter(Boolean)
}

export function listTrustedPeers({ baseDir = '' } = {}) {
  return readTrustedPeersDoc(baseDir)
}

export function isPeerTrusted(publicKeyHex, { baseDir = '' } = {}) {
  const clean = normalizePublicKeyHex(publicKeyHex)
  if (!clean) return false
  return readTrustedPeersDoc(baseDir).some((p) => p.publicKeyHex === clean)
}

export function trustPeer(
  { publicKeyHex, name = 'Polaris Peer', os: peerOs = 'unknown', codeId = '', directUrl = '' } = {},
  { baseDir = '' } = {}
) {
  const clean = normalizePublicKeyHex(publicKeyHex)
  if (!clean) {
    throw new Error('Invalid Ed25519 publicKeyHex')
  }
  const peers = readTrustedPeersDoc(baseDir)
  const now = Date.now()
  const idx = peers.findIndex((p) => p.publicKeyHex === clean)
  const record = {
    publicKeyHex: clean,
    fingerprint: computePublicKeyFingerprint(clean),
    name: String(name || (idx >= 0 ? peers[idx].name : '') || 'Polaris Peer'),
    os: String(peerOs || (idx >= 0 ? peers[idx].os : '') || 'unknown'),
    codeId: String(codeId || (idx >= 0 ? peers[idx].codeId : '') || ''),
    directUrl: String(directUrl || (idx >= 0 ? peers[idx].directUrl : '') || ''),
    trustedAt: idx >= 0 ? peers[idx].trustedAt : now,
    lastSeenAt: now,
  }
  if (idx >= 0) peers[idx] = record
  else peers.unshift(record)
  writeJsonAtomic(getTrustedPeersPath(baseDir), { schema: 1, peers })
  return record
}

export function revokeTrustedPeer(publicKeyHex, { baseDir = '' } = {}) {
  const clean = normalizePublicKeyHex(publicKeyHex)
  if (!clean) return { ok: true, removed: false }
  const peers = readTrustedPeersDoc(baseDir)
  const next = peers.filter((p) => p.publicKeyHex !== clean)
  const removed = next.length !== peers.length
  if (removed) {
    writeJsonAtomic(getTrustedPeersPath(baseDir), { schema: 1, peers: next })
  }
  return { ok: true, removed }
}

// ---------------------------------------------------------------------------
// Personal Root CA (Workspace CA), Offline Device Certificates & CRL Gossip
// ---------------------------------------------------------------------------

function getWorkspaceCaPath(baseDir = '') {
  return path.join(resolveBaseDir(baseDir), 'workspace-ca.json')
}

function buildPublicWorkspaceSummary(doc) {
  if (!doc || !doc.rootPublicKeyHex || !doc.deviceCert) {
    return {
      configured: false,
      isAdmin: false,
      workspaceId: '',
      workspaceName: '',
      rootPublicKeyHex: '',
      rootFingerprint: '',
      deviceCert: null,
      crl: null,
    }
  }
  const rootPub = normalizePublicKeyHex(doc.rootPublicKeyHex)
  return {
    configured: true,
    isAdmin: Boolean(doc.rootPrivateKeyEncrypted),
    workspaceId: String(doc.workspaceId || computeWorkspaceId(rootPub)),
    workspaceName: String(doc.workspaceName || doc.deviceCert?.payload?.workspaceName || '我的 Polaris 设备组'),
    rootPublicKeyHex: rootPub,
    rootFingerprint: computePublicKeyFingerprint(rootPub),
    deviceCert: doc.deviceCert || null,
    crl: doc.crl || null,
  }
}

export function verifySignedCrl(crl, expectedRootPublicKeyHex = '') {
  if (!crl || typeof crl !== 'object' || crl.schema !== 1 || !crl.payload || typeof crl.payload !== 'object') {
    return { ok: false, reason: 'invalid-crl-envelope' }
  }
  const p = crl.payload
  if (p.purpose !== 'polaris-workspace-crl') {
    return { ok: false, reason: 'invalid-crl-purpose' }
  }
  const rootPub = normalizePublicKeyHex(p.rootPublicKeyHex)
  if (!rootPub) return { ok: false, reason: 'invalid-root-key' }
  if (expectedRootPublicKeyHex && normalizePublicKeyHex(expectedRootPublicKeyHex) !== rootPub) {
    return { ok: false, reason: 'root-key-mismatch' }
  }
  if (p.workspaceId !== computeWorkspaceId(rootPub)) {
    return { ok: false, reason: 'workspace-id-mismatch' }
  }
  const sigCheck = verifyEd25519Payload(p, crl.signatureHex, rootPub)
  if (!sigCheck.ok) return sigCheck
  const rev = Number(p.rev)
  if (!Number.isInteger(rev) || rev < 0) return { ok: false, reason: 'invalid-crl-rev' }
  const revokedPublicKeys = Array.isArray(p.revokedPublicKeys)
    ? p.revokedPublicKeys.map(normalizePublicKeyHex).filter(Boolean)
    : []
  return { ok: true, rev, revokedPublicKeys, rootPublicKeyHex: rootPub, workspaceId: p.workspaceId }
}

export function verifyDeviceCertificate(cert, { expectedRootPublicKeyHex = '', crl = null, nowMs = Date.now() } = {}) {
  if (!cert || typeof cert !== 'object' || cert.schema !== 1 || !cert.payload || typeof cert.payload !== 'object') {
    return { ok: false, reason: 'invalid-cert-envelope' }
  }
  const p = cert.payload
  if (p.purpose !== 'polaris-device-cert') {
    return { ok: false, reason: 'invalid-cert-purpose' }
  }
  const rootPub = normalizePublicKeyHex(p.rootPublicKeyHex)
  const devPub = normalizePublicKeyHex(p.devicePublicKeyHex)
  if (!rootPub || !devPub) return { ok: false, reason: 'invalid-cert-keys' }
  if (expectedRootPublicKeyHex && normalizePublicKeyHex(expectedRootPublicKeyHex) !== rootPub) {
    return { ok: false, reason: 'root-key-mismatch' }
  }
  if (p.workspaceId !== computeWorkspaceId(rootPub)) {
    return { ok: false, reason: 'workspace-id-mismatch' }
  }
  if (p.expiresAt !== null && p.expiresAt !== undefined && Number(p.expiresAt) <= Number(nowMs)) {
    return { ok: false, reason: 'cert-expired' }
  }
  const sigCheck = verifyEd25519Payload(p, cert.signatureHex, rootPub)
  if (!sigCheck.ok) return sigCheck

  if (crl) {
    const crlVer = verifySignedCrl(crl, rootPub)
    if (crlVer.ok && crlVer.revokedPublicKeys.includes(devPub)) {
      return { ok: false, reason: 'device-revoked', revoked: true }
    }
  }

  return {
    ok: true,
    workspaceId: p.workspaceId,
    workspaceName: String(p.workspaceName || ''),
    rootPublicKeyHex: rootPub,
    devicePublicKeyHex: devPub,
    deviceFingerprint: computePublicKeyFingerprint(devPub),
    deviceName: String(p.deviceName || ''),
    deviceOs: String(p.deviceOs || ''),
  }
}

export function getWorkspaceState({ baseDir = '' } = {}) {
  const doc = readJsonSafe(getWorkspaceCaPath(baseDir), null)
  return buildPublicWorkspaceSummary(doc)
}

function buildSignedCert({
  rootPrivateKeyPem,
  rootPublicKeyHex,
  workspaceId,
  workspaceName,
  devicePublicKeyHex,
  deviceName,
  deviceOs,
  issuedAt = Date.now(),
  expiresAt = null,
}) {
  const payload = {
    purpose: 'polaris-device-cert',
    workspaceId,
    workspaceName: String(workspaceName || '我的 Polaris 设备组'),
    rootPublicKeyHex,
    devicePublicKeyHex: normalizePublicKeyHex(devicePublicKeyHex),
    deviceName: String(deviceName || 'Polaris Device'),
    deviceOs: String(deviceOs || 'unknown'),
    issuedAt,
    expiresAt: expiresAt ?? null,
  }
  return {
    schema: 1,
    payload,
    signatureHex: signEd25519Payload(payload, rootPrivateKeyPem),
  }
}

function buildSignedCrl({
  rootPrivateKeyPem,
  rootPublicKeyHex,
  workspaceId,
  rev,
  revokedPublicKeys,
  updatedAt = Date.now(),
}) {
  const cleanList = Array.from(new Set((revokedPublicKeys || []).map(normalizePublicKeyHex).filter(Boolean))).sort()
  const payload = {
    purpose: 'polaris-workspace-crl',
    workspaceId,
    rootPublicKeyHex,
    rev: Number(rev) || 0,
    revokedPublicKeys: cleanList,
    updatedAt,
  }
  return {
    schema: 1,
    payload,
    signatureHex: signEd25519Payload(payload, rootPrivateKeyPem),
  }
}

export function createWorkspaceCa({
  workspaceName = '我的 Polaris 设备组',
  deviceName = os.hostname(),
  deviceOs = process.platform,
  baseDir = '',
  encryptSecret = defaultEncryptSecret,
  decryptSecret = defaultDecryptSecret,
} = {}) {
  const localIdentity = loadOrCreateDeviceIdentity({ baseDir, encryptSecret, decryptSecret })
  const rootId = generateDeviceIdentity()
  const workspaceId = computeWorkspaceId(rootId.publicKeyHex)
  const now = Date.now()
  const deviceCert = buildSignedCert({
    rootPrivateKeyPem: rootId.privateKeyPem,
    rootPublicKeyHex: rootId.publicKeyHex,
    workspaceId,
    workspaceName,
    devicePublicKeyHex: localIdentity.publicKeyHex,
    deviceName,
    deviceOs,
    issuedAt: now,
  })
  const crl = buildSignedCrl({
    rootPrivateKeyPem: rootId.privateKeyPem,
    rootPublicKeyHex: rootId.publicKeyHex,
    workspaceId,
    rev: 0,
    revokedPublicKeys: [],
    updatedAt: now,
  })
  const rootPrivateKeyEncrypted =
    typeof encryptSecret === 'function' ? encryptSecret(rootId.privateKeyPem) : rootId.privateKeyPem
  const doc = {
    schema: 1,
    workspaceId,
    workspaceName: String(workspaceName || '我的 Polaris 设备组'),
    rootPublicKeyHex: rootId.publicKeyHex,
    rootPrivateKeyEncrypted,
    deviceCert,
    crl,
    createdAt: now,
  }
  writeJsonAtomic(getWorkspaceCaPath(baseDir), doc)
  return buildPublicWorkspaceSummary(doc)
}

export function issueDeviceCertificate(
  { devicePublicKeyHex, deviceName = 'Polaris Device', deviceOs = 'unknown', expiresAt = null } = {},
  { baseDir = '', decryptSecret = defaultDecryptSecret } = {}
) {
  const targetPub = normalizePublicKeyHex(devicePublicKeyHex)
  if (!targetPub) {
    throw new Error('Invalid target devicePublicKeyHex (expected 64-char Ed25519 hex)')
  }
  const doc = readJsonSafe(getWorkspaceCaPath(baseDir), null)
  if (!doc || !doc.rootPrivateKeyEncrypted || !doc.rootPublicKeyHex) {
    throw new Error('Workspace Root CA admin key not initialized on this device')
  }
  const rootPrivateKeyPem =
    typeof decryptSecret === 'function' ? decryptSecret(doc.rootPrivateKeyEncrypted) : doc.rootPrivateKeyEncrypted
  if (!rootPrivateKeyPem || !rootPrivateKeyPem.includes('BEGIN PRIVATE KEY')) {
    throw new Error('Failed to decrypt Workspace Root CA private key')
  }
  const workspaceId = String(doc.workspaceId || computeWorkspaceId(doc.rootPublicKeyHex))
  const cert = buildSignedCert({
    rootPrivateKeyPem,
    rootPublicKeyHex: doc.rootPublicKeyHex,
    workspaceId,
    workspaceName: doc.workspaceName,
    devicePublicKeyHex: targetPub,
    deviceName,
    deviceOs,
    issuedAt: Date.now(),
    expiresAt,
  })
  const bundleObj = { cert, crl: doc.crl || null }
  const inviteBundle = `polaris-cert://${Buffer.from(JSON.stringify(bundleObj), 'utf8').toString('base64url')}`
  return {
    ok: true,
    cert,
    crl: doc.crl || null,
    inviteBundle,
  }
}

export function parseInviteBundle(raw) {
  if (!raw) throw new Error('Empty certificate bundle')
  if (typeof raw === 'object') {
    if (raw.cert) return { cert: raw.cert, crl: raw.crl || null }
    if (raw.payload?.purpose === 'polaris-device-cert') return { cert: raw, crl: null }
    throw new Error('Unrecognized certificate object')
  }
  const text = String(raw).trim()
  if (text.startsWith('polaris-cert://')) {
    const encoded = text.slice('polaris-cert://'.length).trim()
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    return parseInviteBundle(decoded)
  }
  const parsed = JSON.parse(text)
  return parseInviteBundle(parsed)
}

export function importDeviceCertificate(
  rawCertOrBundle,
  { baseDir = '', encryptSecret = defaultEncryptSecret, decryptSecret = defaultDecryptSecret } = {}
) {
  const { cert, crl } = parseInviteBundle(rawCertOrBundle)
  const localIdentity = loadOrCreateDeviceIdentity({ baseDir, encryptSecret, decryptSecret })
  const ver = verifyDeviceCertificate(cert, { crl })
  if (!ver.ok) {
    throw new Error(`Invalid device certificate: ${ver.reason}`)
  }
  if (ver.devicePublicKeyHex !== localIdentity.publicKeyHex) {
    throw new Error('Certificate belongs to a different device public key')
  }

  let verifiedCrl = null
  if (crl) {
    const crlVer = verifySignedCrl(crl, ver.rootPublicKeyHex)
    if (!crlVer.ok) {
      throw new Error(`Invalid bundled CRL: ${crlVer.reason}`)
    }
    verifiedCrl = crl
  }

  const existing = readJsonSafe(getWorkspaceCaPath(baseDir), null)
  const preserveAdminKey =
    existing && normalizePublicKeyHex(existing.rootPublicKeyHex) === ver.rootPublicKeyHex
      ? String(existing.rootPrivateKeyEncrypted || '')
      : ''

  const doc = {
    schema: 1,
    workspaceId: ver.workspaceId,
    workspaceName: ver.workspaceName || '我的 Polaris 设备组',
    rootPublicKeyHex: ver.rootPublicKeyHex,
    rootPrivateKeyEncrypted: preserveAdminKey,
    deviceCert: cert,
    crl: verifiedCrl || (existing && existing.rootPublicKeyHex === ver.rootPublicKeyHex ? existing.crl : null),
    createdAt: Number(existing?.createdAt) || Date.now(),
  }
  writeJsonAtomic(getWorkspaceCaPath(baseDir), doc)
  return buildPublicWorkspaceSummary(doc)
}

export function revokeWorkspaceDevice(
  devicePublicKeyHex,
  { baseDir = '', decryptSecret = defaultDecryptSecret } = {}
) {
  const targetPub = normalizePublicKeyHex(devicePublicKeyHex)
  if (!targetPub) {
    throw new Error('Invalid target devicePublicKeyHex')
  }
  const doc = readJsonSafe(getWorkspaceCaPath(baseDir), null)
  if (!doc || !doc.rootPrivateKeyEncrypted || !doc.rootPublicKeyHex) {
    throw new Error('Workspace Root CA admin key not initialized on this device')
  }
  const rootPrivateKeyPem =
    typeof decryptSecret === 'function' ? decryptSecret(doc.rootPrivateKeyEncrypted) : doc.rootPrivateKeyEncrypted
  if (!rootPrivateKeyPem || !rootPrivateKeyPem.includes('BEGIN PRIVATE KEY')) {
    throw new Error('Failed to decrypt Workspace Root CA private key')
  }
  const prevCrl = doc.crl && verifySignedCrl(doc.crl, doc.rootPublicKeyHex).ok ? doc.crl : null
  const prevRev = prevCrl ? Number(prevCrl.payload.rev) : 0
  const prevList = prevCrl ? prevCrl.payload.revokedPublicKeys : []
  const nextCrl = buildSignedCrl({
    rootPrivateKeyPem,
    rootPublicKeyHex: doc.rootPublicKeyHex,
    workspaceId: doc.workspaceId,
    rev: prevRev + 1,
    revokedPublicKeys: [...prevList, targetPub],
    updatedAt: Date.now(),
  })
  const nextDoc = { ...doc, crl: nextCrl }
  writeJsonAtomic(getWorkspaceCaPath(baseDir), nextDoc)
  return { ok: true, crl: nextCrl, workspace: buildPublicWorkspaceSummary(nextDoc) }
}

export function mergeWorkspaceCrl(incomingCrl, { baseDir = '' } = {}) {
  const doc = readJsonSafe(getWorkspaceCaPath(baseDir), null)
  if (!doc || !doc.rootPublicKeyHex) {
    return { ok: false, updated: false, reason: 'workspace-not-configured' }
  }
  const incomingVer = verifySignedCrl(incomingCrl, doc.rootPublicKeyHex)
  if (!incomingVer.ok) {
    return { ok: false, updated: false, reason: incomingVer.reason }
  }
  const currentVer = doc.crl ? verifySignedCrl(doc.crl, doc.rootPublicKeyHex) : { ok: false, rev: -1 }
  const currentRev = currentVer.ok ? currentVer.rev : -1
  if (incomingVer.rev > currentRev) {
    const nextDoc = { ...doc, crl: incomingCrl }
    writeJsonAtomic(getWorkspaceCaPath(baseDir), nextDoc)
    return { ok: true, updated: true, rev: incomingVer.rev }
  }
  return { ok: true, updated: false, rev: currentRev }
}

/**
 * Verifies an incoming session peer proof using Workspace CA (+ CRL gossip) first,
 * then pairwise Ed25519 trust store.
 */
export function verifyIncomingPeerAuth({
  peerAuth,
  sessionId,
  fromClientId,
  targetClientId,
  baseDir = '',
  nowMs = Date.now(),
  maxSkewMs = 120_000,
}) {
  if (!peerAuth || typeof peerAuth !== 'object') {
    return { ok: false, trusted: false, revoked: false, trustSource: 'none', reason: 'missing-peer-auth' }
  }
  const challenge = verifyPeerChallenge({
    publicKeyHex: peerAuth.publicKeyHex,
    signatureHex: peerAuth.signatureHex,
    sessionId,
    fromClientId,
    targetClientId,
    timestampMs: peerAuth.timestampMs,
    nowMs,
    maxSkewMs,
  })
  if (!challenge.ok) {
    return { ok: false, trusted: false, revoked: false, trustSource: 'none', reason: challenge.reason }
  }

  if (peerAuth.crl) {
    mergeWorkspaceCrl(peerAuth.crl, { baseDir })
  }

  const cleanPub = normalizePublicKeyHex(peerAuth.publicKeyHex)
  const workspace = getWorkspaceState({ baseDir })

  if (workspace.configured && peerAuth.deviceCert) {
    const certCheck = verifyDeviceCertificate(peerAuth.deviceCert, {
      expectedRootPublicKeyHex: workspace.rootPublicKeyHex,
      crl: workspace.crl,
      nowMs,
    })
    if (!certCheck.ok && certCheck.revoked && peerAuth.deviceCert?.payload?.devicePublicKeyHex === cleanPub) {
      return {
        ok: true,
        trusted: false,
        revoked: true,
        trustSource: 'revoked',
        fingerprint: challenge.fingerprint,
        reason: 'device-revoked',
      }
    }
    if (certCheck.ok && certCheck.devicePublicKeyHex === cleanPub) {
      return {
        ok: true,
        trusted: true,
        revoked: false,
        trustSource: 'workspace-ca',
        workspaceId: workspace.workspaceId,
        fingerprint: challenge.fingerprint,
      }
    }
  }

  if (isPeerTrusted(cleanPub, { baseDir })) {
    return {
      ok: true,
      trusted: true,
      revoked: false,
      trustSource: 'pairwise',
      fingerprint: challenge.fingerprint,
    }
  }

  return {
    ok: true,
    trusted: false,
    revoked: false,
    trustSource: 'none',
    fingerprint: challenge.fingerprint,
  }
}

// ---------------------------------------------------------------------------
// Persistent Peer Endpoint Address Book (Mesh / Tailscale / LAN / IPv6 Gossip)
// ---------------------------------------------------------------------------

function getPeerEndpointsPath(baseDir = '') {
  return path.join(resolveBaseDir(baseDir), 'peer-endpoints.json')
}

function normalizeEndpointEntry(entry, defaultUpdatedAt) {
  if (!entry || typeof entry !== 'object') return null
  const wsUrl = String(entry.wsUrl || '').trim()
  if (!/^wss?:\/\/[^/\s]+/i.test(wsUrl)) return null
  const host = String(entry.host || '').trim()
  const port = Math.max(1, Math.min(65535, Number(entry.port) || 9446))
  const kind = entry.kind === 'lan' || entry.kind === 'ipv6' || entry.kind === 'mesh' ? entry.kind : 'mesh'
  const meshProvider =
    entry.meshProvider === 'tailscale' || entry.meshProvider === 'generic' ? entry.meshProvider : undefined
  const dnsName = entry.dnsName ? String(entry.dnsName).trim().slice(0, 128) : undefined
  return {
    kind,
    label: String(entry.label || (kind === 'mesh' ? 'Mesh 直连' : kind === 'lan' ? '局域网 LAN' : 'IPv6 直连')).slice(0, 64),
    host: host.slice(0, 128),
    port,
    wsUrl: wsUrl.slice(0, 256),
    ...(dnsName ? { dnsName } : {}),
    ...(meshProvider ? { meshProvider } : {}),
    updatedAt: Number(entry.updatedAt) || defaultUpdatedAt,
  }
}

function readPeerEndpointsDoc(baseDir = '') {
  const doc = readJsonSafe(getPeerEndpointsPath(baseDir), { schema: 1, records: [] })
  const list = Array.isArray(doc?.records) ? doc.records : []
  return list
    .map((r) => {
      const pk = normalizePublicKeyHex(r?.publicKeyHex)
      if (!pk) return null
      const updatedAt = Number(r?.updatedAt) || Date.now()
      const eps = (Array.isArray(r?.endpoints) ? r.endpoints : [])
        .map((ep) => normalizeEndpointEntry(ep, updatedAt))
        .filter(Boolean)
        .slice(0, 8)
      return {
        publicKeyHex: pk,
        fingerprint: String(r?.fingerprint || computePublicKeyFingerprint(pk)),
        workspaceId: String(r?.workspaceId || ''),
        name: String(r?.name || 'Polaris Peer'),
        os: String(r?.os || 'unknown'),
        clientId: String(r?.clientId || ''),
        source: String(r?.source || 'gossip'),
        updatedAt,
        endpoints: eps,
      }
    })
    .filter(Boolean)
}

export function recordPeerEndpoints(
  {
    publicKeyHex,
    fingerprint = '',
    workspaceId = '',
    name = 'Polaris Peer',
    os: peerOs = 'unknown',
    clientId = '',
    endpoints = [],
    source = 'gossip',
    updatedAt = Date.now(),
  } = {},
  { baseDir = '' } = {}
) {
  const cleanPub = normalizePublicKeyHex(publicKeyHex)
  if (!cleanPub) return null
  const ts = Number(updatedAt) || Date.now()
  const incoming = (Array.isArray(endpoints) ? endpoints : [])
    .map((ep) => normalizeEndpointEntry(ep, ts))
    .filter(Boolean)
  if (!incoming.length) return null

  const records = readPeerEndpointsDoc(baseDir)
  const idx = records.findIndex((r) => r.publicKeyHex === cleanPub)
  const prev = idx >= 0 ? records[idx] : null

  const byWs = new Map()
  for (const ep of prev?.endpoints || []) {
    byWs.set(ep.wsUrl, ep)
  }
  for (const ep of incoming) {
    const old = byWs.get(ep.wsUrl)
    if (!old || ep.updatedAt >= old.updatedAt) {
      byWs.set(ep.wsUrl, ep)
    }
  }

  const kindPriority = { mesh: 0, lan: 1, ipv6: 2 }
  const mergedEndpoints = Array.from(byWs.values())
    .sort((a, b) => {
      const pa = kindPriority[a.kind] ?? 9
      const pb = kindPriority[b.kind] ?? 9
      if (pa !== pb) return pa - pb
      return b.updatedAt - a.updatedAt
    })
    .slice(0, 8)

  const merged = {
    publicKeyHex: cleanPub,
    fingerprint: String(fingerprint || prev?.fingerprint || computePublicKeyFingerprint(cleanPub)),
    workspaceId: String(workspaceId || prev?.workspaceId || ''),
    name: String(name || prev?.name || 'Polaris Peer'),
    os: String(peerOs || prev?.os || 'unknown'),
    clientId: String(clientId || prev?.clientId || ''),
    source: String(source || prev?.source || 'gossip'),
    updatedAt: Math.max(ts, Number(prev?.updatedAt) || 0),
    endpoints: mergedEndpoints,
  }

  if (idx >= 0) records[idx] = merged
  else records.unshift(merged)

  records.sort((a, b) => b.updatedAt - a.updatedAt)
  writeJsonAtomic(getPeerEndpointsPath(baseDir), { schema: 1, records: records.slice(0, 64) })
  return merged
}

export function listKnownPeerEndpoints({ workspaceId = '', publicKeyHex = '', baseDir = '' } = {}) {
  const cleanPub = publicKeyHex ? normalizePublicKeyHex(publicKeyHex) : ''
  const cleanWs = String(workspaceId || '').trim()
  return readPeerEndpointsDoc(baseDir)
    .filter((r) => {
      if (cleanPub && r.publicKeyHex !== cleanPub) return false
      if (cleanWs && r.workspaceId !== cleanWs) return false
      return true
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function removeKnownPeerEndpoints(publicKeyHex, { baseDir = '' } = {}) {
  const cleanPub = normalizePublicKeyHex(publicKeyHex)
  if (!cleanPub) return { ok: true, removed: false }
  const records = readPeerEndpointsDoc(baseDir)
  const next = records.filter((r) => r.publicKeyHex !== cleanPub)
  const removed = next.length !== records.length
  if (removed) {
    writeJsonAtomic(getPeerEndpointsPath(baseDir), { schema: 1, records: next })
  }
  return { ok: true, removed }
}

