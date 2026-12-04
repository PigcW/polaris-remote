import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { API_PATHS, ERROR_CODES, WS_TYPES } from '../../shared/protocol.mjs'
import {
  maskPhone,
  normalizeEmail,
  normalizePhone,
  parseAccountIdentifier,
} from '../../shared/accountIdentity.mjs'

function getEasyRemoteHome() {
  return process.env.EASYREMOTE_HOME || path.join(os.homedir(), '.easyremote')
}

function ensureAccountSigningSecret() {
  const envSecret = String(process.env.EASYREMOTE_ACCOUNT_SECRET || '').trim()
  if (envSecret.length >= 16) return envSecret
  const secretPath = path.join(getEasyRemoteHome(), 'account_signing_secret')
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim()
      if (existing.length >= 32) return existing
    }
    const generated = crypto.randomBytes(32).toString('hex')
    fs.mkdirSync(path.dirname(secretPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(secretPath, generated + '\n', { encoding: 'utf8', mode: 0o600 })
    return generated
  } catch {
    return crypto.randomBytes(32).toString('hex')
  }
}

export function hashAccountPassword(password, salt = 'er_default_salt') {
  return `${salt}:${crypto.scryptSync(String(password), salt, 32).toString('hex')}`
}

export function verifyAccountPassword(password, storedHash) {
  const [salt, expected] = String(storedHash || '').split(':')
  if (!salt || !expected) return false
  const actual = crypto.scryptSync(String(password), salt, 32).toString('hex')
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

function isRealMac(mac) {
  const normalized = String(mac || '').trim().toLowerCase()
  return Boolean(normalized && normalized !== '00:00:00:00:00:00' && normalized !== '00-00-00-00-00-00')
}

export function isSamePhysicalDevice(a, b) {
  if (!a || !b) return false
  if (isRealMac(a.macAddress) && isRealMac(b.macAddress)) {
    if (String(a.macAddress).trim().toLowerCase() === String(b.macAddress).trim().toLowerCase()) {
      return true
    }
  }
  const nameA = String(a.name || '').trim()
  const nameB = String(b.name || '').trim()
  const osA = String(a.os || '').trim().toLowerCase()
  const osB = String(b.os || '').trim().toLowerCase()
  return Boolean(nameA && nameB && osA && osB && nameA === nameB && osA === osB)
}

export function safeTokenEquals(a, b) {
  const sA = String(a || '')
  const sB = String(b || '')
  if (!sA || !sB || sA.length !== sB.length) return false
  return crypto.timingSafeEqual(Buffer.from(sA), Buffer.from(sB))
}

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function rowToAccount(row) {
  if (!row) return null
  return {
    accountId: row.account_id,
    nickname: row.nickname,
    email: row.email || '',
    phone: row.phone || '',
    passwordHash: row.password_hash,
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  }
}

function rowToDevice(row) {
  return {
    clientId: row.client_id,
    codeId: row.code_id || '',
    name: row.name || '',
    os: row.os || '',
    runtime: row.runtime || 'electron',
    macAddress: row.mac_address || '',
    specs: safeJsonParse(row.specs_json, {}),
    monitors: safeJsonParse(row.monitors_json, []),
    ip: row.ip || '',
    lastSeenAt: Number(row.last_seen_at || 0),
  }
}

/**
 * Manages persisted user accounts, HMAC session tokens, bound-device history,
 * and auth HTTP routes backed by WAL-enabled SQLite (`node:sqlite`).
 */
export function createAuthService({
  peersByClientId,
  authToken = '',
  sendJson,
  sendHttpJson,
  readBodyJson,
  onPeersUpdated,
}) {
  const dataDir = getEasyRemoteHome()
  const dbPath = path.join(dataDir, 'polaris.sqlite')
  const legacyJsonPath = path.join(dataDir, 'server_accounts.json')
  const accountTokenSecret = ensureAccountSigningSecret()

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(dbPath)
  try {
    fs.chmodSync(dbPath, 0o600)
  } catch {
    // ignore chmod failure on virtual filesystems
  }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS accounts (
      account_id TEXT PRIMARY KEY,
      nickname TEXT NOT NULL,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS account_devices (
      account_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      code_id TEXT DEFAULT '',
      name TEXT DEFAULT '',
      os TEXT DEFAULT '',
      runtime TEXT DEFAULT 'electron',
      mac_address TEXT DEFAULT '',
      specs_json TEXT DEFAULT '{}',
      monitors_json TEXT DEFAULT '[]',
      ip TEXT DEFAULT '',
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, client_id)
    );

    CREATE INDEX IF NOT EXISTS idx_account_devices_account
      ON account_devices(account_id, last_seen_at DESC);
  `)

  // Prepared statements
  const stmtGetById = db.prepare('SELECT * FROM accounts WHERE account_id = ? LIMIT 1')
  const stmtGetByEmail = db.prepare('SELECT * FROM accounts WHERE lower(email) = ? LIMIT 1')
  const stmtListPhoneAccounts = db.prepare(
    "SELECT * FROM accounts WHERE phone IS NOT NULL AND phone != '' AND instr(phone, '*') = 0"
  )
  const stmtCountAccounts = db.prepare('SELECT COUNT(*) AS cnt FROM accounts')
  const stmtCountDevices = db.prepare('SELECT COUNT(*) AS cnt FROM account_devices')
  const stmtInsertIgnoreAccount = db.prepare(`
    INSERT OR IGNORE INTO accounts (
      account_id, nickname, email, phone, password_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const stmtUpdateNickname = db.prepare(
    'UPDATE accounts SET nickname = ?, updated_at = ? WHERE account_id = ?'
  )
  const stmtListDevicesForAccount = db.prepare(
    'SELECT * FROM account_devices WHERE account_id = ? ORDER BY last_seen_at DESC'
  )
  const stmtUpsertDevice = db.prepare(`
    INSERT INTO account_devices (
      account_id, client_id, code_id, name, os, runtime, mac_address, specs_json, monitors_json, ip, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, client_id) DO UPDATE SET
      code_id = excluded.code_id,
      name = excluded.name,
      os = excluded.os,
      runtime = excluded.runtime,
      mac_address = excluded.mac_address,
      specs_json = excluded.specs_json,
      monitors_json = excluded.monitors_json,
      ip = excluded.ip,
      last_seen_at = excluded.last_seen_at
  `)
  const stmtDeleteDevice = db.prepare(
    'DELETE FROM account_devices WHERE account_id = ? AND client_id = ?'
  )
  const stmtDistinctDeviceAccounts = db.prepare(
    'SELECT DISTINCT account_id FROM account_devices'
  )

  function dedupAccountDevices(accountId) {
    const rows = stmtListDevicesForAccount.all(accountId)
    if (rows.length <= 1) return false

    rows.sort((a, b) => {
      const onlineA = peersByClientId.has(a.client_id) ? 1 : 0
      const onlineB = peersByClientId.has(b.client_id) ? 1 : 0
      if (onlineA !== onlineB) return onlineB - onlineA
      return Number(b.last_seen_at || 0) - Number(a.last_seen_at || 0)
    })

    const kept = []
    let removed = false
    for (const row of rows) {
      const dev = rowToDevice(row)
      if (kept.some((k) => isSamePhysicalDevice(dev, k))) {
        stmtDeleteDevice.run(accountId, row.client_id)
        removed = true
      } else {
        kept.push(dev)
      }
    }
    return removed
  }

  // One-time import from legacy server_accounts.json + default seed + device dedup
  ;(() => {
    const now = Date.now()
    if (fs.existsSync(legacyJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacyJsonPath, 'utf8'))
        const rawAccounts = parsed?.accounts || {}
        for (const [accId, rawAcc] of Object.entries(rawAccounts)) {
          if (!rawAcc) continue
          const cleanEmail = rawAcc.email ? normalizeEmail(rawAcc.email) : null
          const cleanPhone = rawAcc.phone ? String(rawAcc.phone).trim() : null
          stmtInsertIgnoreAccount.run(
            String(rawAcc.accountId || accId),
            String(rawAcc.nickname || `用户 ${String(accId).slice(-4)}`),
            cleanEmail || null,
            cleanPhone || null,
            String(rawAcc.passwordHash || hashAccountPassword('123456')),
            Number(rawAcc.createdAt || now),
            Number(rawAcc.updatedAt || rawAcc.createdAt || now)
          )
        }
        const rawDevices = parsed?.accountDevices || {}
        for (const [accId, devMap] of Object.entries(rawDevices)) {
          if (!devMap || typeof devMap !== 'object') continue
          for (const [cid, dev] of Object.entries(devMap)) {
            if (!dev) continue
            stmtUpsertDevice.run(
              accId,
              String(dev.clientId || cid),
              String(dev.codeId || ''),
              String(dev.name || ''),
              String(dev.os || ''),
              String(dev.runtime || 'electron'),
              String(dev.macAddress || ''),
              JSON.stringify(dev.specs || {}),
              JSON.stringify(dev.monitors || []),
              String(dev.ip || ''),
              Number(dev.lastSeenAt || now)
            )
          }
        }
      } catch {
        // ignore corrupt legacy json
      }
    }

    const total = Number(stmtCountAccounts.get()?.cnt || 0)
    if (total === 0 && process.env.EASYREMOTE_SEED_DEMO !== '0') {
      stmtInsertIgnoreAccount.run(
        '318904512',
        'Polaris User',
        null,
        '138****4512',
        hashAccountPassword('123456'),
        now,
        now
      )
      stmtInsertIgnoreAccount.run(
        '888666001',
        '测试访客账号',
        null,
        '139****6001',
        hashAccountPassword('123456'),
        now,
        now
      )
    }

    for (const row of stmtDistinctDeviceAccounts.all()) {
      if (row?.account_id) dedupAccountDevices(row.account_id)
    }
  })()

  function signAccountToken(accountId, nickname) {
    const exp = Date.now() + 30 * 24 * 3600 * 1000
    const payload = Buffer.from(JSON.stringify({ accountId, nickname, exp })).toString('base64url')
    const sig = crypto.createHmac('sha256', accountTokenSecret).update(payload).digest('base64url')
    return `${payload}.${sig}`
  }

  function verifyAccountToken(token) {
    const parts = String(token || '').split('.')
    if (parts.length !== 2) return null
    const [payload, sig] = parts
    const expected = crypto.createHmac('sha256', accountTokenSecret).update(payload).digest('base64url')
    if (sig.length !== expected.length) return null
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      if (!data?.accountId || (data.exp && data.exp < Date.now())) return null
      return data
    } catch {
      return null
    }
  }

  function extractAccountToken(req, body = {}) {
    const headerTok = String(req?.headers?.['x-account-token'] || '').trim()
    if (headerTok) return headerTok
    const bodyTok = String(body?.accountToken || body?.token || '').trim()
    if (bodyTok) return bodyTok
    const authHeader = String(req?.headers?.authorization || '')
    if (authHeader.startsWith('Bearer ')) {
      const bearer = authHeader.slice(7).trim()
      if (bearer.includes('.') && (!authToken || !safeTokenEquals(bearer, authToken))) {
        return bearer
      }
    }
    return ''
  }

  function resolveVerifiedAccountId(claimedAccountId, accountToken) {
    const claimed = String(claimedAccountId || '').trim()
    const verifiedTok = verifyAccountToken(accountToken)
    if (!verifiedTok) return ''
    const exists = stmtGetById.get(verifiedTok.accountId)
    if (exists && (!claimed || claimed === verifiedTok.accountId)) {
      return verifiedTok.accountId
    }
    return ''
  }

  function recordBoundDevice(peer) {
    if (!peer?.accountId || !peer?.clientId) return
    const existingRows = stmtListDevicesForAccount.all(peer.accountId)
    for (const row of existingRows) {
      if (row.client_id !== peer.clientId && isSamePhysicalDevice(rowToDevice(row), peer)) {
        stmtDeleteDevice.run(peer.accountId, row.client_id)
      }
    }
    stmtUpsertDevice.run(
      peer.accountId,
      peer.clientId,
      String(peer.codeId || ''),
      String(peer.name || ''),
      String(peer.os || ''),
      String(peer.runtime || 'electron'),
      String(peer.macAddress || ''),
      JSON.stringify(peer.specs || {}),
      JSON.stringify(peer.monitors || []),
      String(peer.ip || ''),
      Date.now()
    )
    dedupAccountDevices(peer.accountId)
  }

  function getOfflineDevicesForAccount(accountId) {
    if (!accountId) return []
    const rows = stmtListDevicesForAccount.all(accountId)
    const onlineSameAccount = []
    for (const p of peersByClientId.values()) {
      if (!p?.ephemeral && p?.accountId === accountId) {
        onlineSameAccount.push(p)
      }
    }
    const out = []
    for (const row of rows) {
      const dev = rowToDevice(row)
      if (peersByClientId.has(dev.clientId)) continue
      if (onlineSameAccount.some((p) => isSamePhysicalDevice(dev, p))) continue
      if (!out.some((kept) => isSamePhysicalDevice(dev, kept))) {
        out.push(dev)
      }
    }
    return out
  }

  function generateUniqueAccountId() {
    for (let i = 0; i < 64; i += 1) {
      const candidate = String(crypto.randomInt(100000000, 999999999))
      if (!stmtGetById.get(candidate)) return candidate
    }
    return String(Date.now()).slice(-9)
  }

  function findAccountByIdentifier(parsed) {
    if (!parsed || parsed.type === 'invalid') return null
    if (parsed.type === 'legacy_id') {
      return rowToAccount(stmtGetById.get(parsed.value))
    }
    if (parsed.type === 'email') {
      return rowToAccount(stmtGetByEmail.get(parsed.value))
    }
    if (parsed.type === 'phone') {
      const rows = stmtListPhoneAccounts.all()
      for (const row of rows) {
        if (row?.phone && normalizePhone(row.phone) === parsed.value) {
          return rowToAccount(row)
        }
      }
      return null
    }
    return null
  }

  function buildPublicAccount(acc, token) {
    return {
      accountId: acc.accountId,
      nickname: acc.nickname,
      email: acc.email || '',
      phone: maskPhone(acc.phone || ''),
      token,
      loggedIn: true,
    }
  }

  function getDbStats() {
    return {
      engine: 'sqlite',
      journalMode: 'WAL',
      path: dbPath,
      accounts: Number(stmtCountAccounts.get()?.cnt || 0),
      devices: Number(stmtCountDevices.get()?.cnt || 0),
    }
  }

  async function handleAuthHttpRoutes(req, res, pathname, reqUrl) {
    if (pathname === API_PATHS.AUTH_LOGIN && req.method === 'POST') {
      const body = await readBodyJson(req)
      const mode = body.mode === 'register' ? 'register' : 'login'
      const registerType =
        body.registerType === 'email' || body.registerType === 'phone' ? body.registerType : undefined
      const rawIdentifier = String(
        body.identifier ||
          (registerType === 'email'
            ? body.email
            : registerType === 'phone'
              ? body.phone
              : body.email || body.phone || body.accountId) ||
          ''
      ).trim()
      const parsed = parseAccountIdentifier(rawIdentifier, mode === 'register' ? registerType : undefined)
      const password = String(body.password || '')
      const nickname = String(body.nickname || '').trim()

      if (parsed.type === 'invalid') {
        sendHttpJson(res, 400, { ok: false, message: parsed.error || '请输入有效的账号标识' })
        return true
      }

      const minPwdLen = mode === 'register' && parsed.type !== 'legacy_id' ? 6 : 4
      if (password.length < minPwdLen) {
        sendHttpJson(res, 400, {
          ok: false,
          message: minPwdLen >= 6 ? '请设置至少 6 位账号密码' : '账号密码至少需要 4 位',
        })
        return true
      }

      let acc = findAccountByIdentifier(parsed)
      if (mode === 'register') {
        if (acc) {
          const existsMsg =
            parsed.type === 'email'
              ? '该邮箱已注册，请直接登录'
              : parsed.type === 'phone'
                ? '该手机号已注册，请直接登录'
                : '该账号 ID 已存在，请直接登录'
          sendHttpJson(res, 409, {
            ok: false,
            code: ERROR_CODES.ACCOUNT_EXISTS,
            message: existsMsg,
          })
          return true
        }
        const assignedId = parsed.type === 'legacy_id' ? parsed.value : generateUniqueAccountId()
        const defaultNick =
          parsed.type === 'email'
            ? parsed.value.split('@')[0]
            : parsed.type === 'phone'
              ? `手机用户 ${parsed.value.slice(-4)}`
              : `用户 ${assignedId.slice(-4)}`
        const finalNick = nickname || defaultNick
        const now = Date.now()
        const emailVal = parsed.type === 'email' ? parsed.value : null
        const phoneVal = parsed.type === 'phone' ? parsed.value : null
        const pwHash = hashAccountPassword(password, crypto.randomBytes(8).toString('hex'))

        stmtInsertIgnoreAccount.run(assignedId, finalNick, emailVal, phoneVal, pwHash, now, now)
        acc = rowToAccount(stmtGetById.get(assignedId))
      } else {
        if (!acc) {
          sendHttpJson(res, 404, {
            ok: false,
            code: ERROR_CODES.ACCOUNT_NOT_FOUND,
            message: '账号不存在，请核对信息或切换至「注册新账号」',
          })
          return true
        }
        if (!verifyAccountPassword(password, acc.passwordHash)) {
          sendHttpJson(res, 401, {
            ok: false,
            code: ERROR_CODES.INVALID_PASSWORD,
            message: '账号或密码错误',
          })
          return true
        }
        if (nickname && nickname !== acc.nickname) {
          stmtUpdateNickname.run(nickname, Date.now(), acc.accountId)
          acc.nickname = nickname
        }
      }

      const token = signAccountToken(acc.accountId, acc.nickname)
      sendHttpJson(res, 200, {
        ok: true,
        account: buildPublicAccount(acc, token),
        offlineDevices: getOfflineDevicesForAccount(acc.accountId),
      })
      return true
    }

    if (pathname === API_PATHS.AUTH_VERIFY && req.method === 'POST') {
      const body = await readBodyJson(req)
      const rawTok = extractAccountToken(req, body)
      const decoded = verifyAccountToken(rawTok)
      const acc = decoded ? rowToAccount(stmtGetById.get(decoded.accountId)) : null
      if (!decoded || !acc) {
        sendHttpJson(res, 401, { ok: false, message: '登录凭证已过期或无效' })
        return true
      }
      sendHttpJson(res, 200, {
        ok: true,
        account: buildPublicAccount({ ...acc, nickname: acc.nickname || decoded.nickname }, rawTok),
        offlineDevices: getOfflineDevicesForAccount(decoded.accountId),
      })
      return true
    }

    if (pathname === API_PATHS.ACCOUNT_KICK && req.method === 'POST') {
      const body = await readBodyJson(req)
      const verified = verifyAccountToken(extractAccountToken(req, body))
      if (!verified || !stmtGetById.get(verified.accountId)) {
        sendHttpJson(res, 401, { ok: false, code: ERROR_CODES.UNAUTHORIZED, message: '请先登录有效账号' })
        return true
      }
      const target = peersByClientId.get(String(body.targetClientId || ''))
      if (!target) {
        sendHttpJson(res, 404, { ok: false, message: '目标设备已离线' })
        return true
      }
      if (!target.accountId || target.accountId !== verified.accountId) {
        sendHttpJson(res, 403, { ok: false, code: ERROR_CODES.FORBIDDEN, message: '无权踢出非同一账号的设备' })
        return true
      }
      sendJson(target.ws, {
        type: WS_TYPES.SESSION_KICKED,
        message: '您的设备已被同账号其他端移除下线',
      })
      try {
        target.ws.close(4002, 'Kicked by same-account manager')
      } catch {
        // ignore close error
      }
      sendHttpJson(res, 200, { ok: true, kickedClientId: target.clientId })
      return true
    }

    if (pathname === API_PATHS.ACCOUNT_DEVICE && req.method === 'DELETE') {
      const body = await readBodyJson(req)
      const verified = verifyAccountToken(extractAccountToken(req, body))
      if (!verified || !stmtGetById.get(verified.accountId)) {
        sendHttpJson(res, 401, { ok: false, code: ERROR_CODES.UNAUTHORIZED, message: '请先登录有效账号' })
        return true
      }
      const accountId = verified.accountId
      const clientId = String(body.clientId || reqUrl.searchParams.get('clientId') || '').trim()
      if (accountId && clientId) {
        const resDel = stmtDeleteDevice.run(accountId, clientId)
        if (resDel?.changes > 0) {
          onPeersUpdated?.()
        }
      }
      sendHttpJson(res, 200, { ok: true })
      return true
    }

    return false
  }

  return {
    signAccountToken,
    verifyAccountToken,
    extractAccountToken,
    resolveVerifiedAccountId,
    recordBoundDevice,
    getOfflineDevicesForAccount,
    getDbStats,
    handleAuthHttpRoutes,
  }
}
