#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import { deleteObject, listObjects, putObjectFile, resolveOssConfig } from '../shared/ossClient.mjs'

function parseFlags(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) {
      out[key] = true
    } else {
      out[key] = next
      i += 1
    }
  }
  return out
}

function loadEnvFile(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1)
    }
    if (key && !process.env[key]) {
      process.env[key] = val
    }
  }
}

function formatUtcStamp(ms = Date.now()) {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
}

function parseStampFromKey(key) {
  const m = String(key || '').match(/polaris-sqlite-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.sqlite\.gz$/)
  if (!m) return NaN
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}

function createConsistentSnapshot(dbPath, snapPath) {
  const escaped = snapPath.replace(/'/g, "''")
  try {
    const srcDb = new DatabaseSync(dbPath, { readOnly: true })
    try {
      srcDb.exec('PRAGMA busy_timeout = 5000;')
      srcDb.exec(`VACUUM INTO '${escaped}';`)
    } finally {
      srcDb.close()
    }
    return 'node:sqlite-vacuum-into'
  } catch (err) {
    // Fallback to sqlite3 CLI `.backup` if read-only VACUUM INTO hits older SQLite or VFS quirks
    execFileSync('sqlite3', [dbPath, `.timeout 5000`, `.backup '${escaped}'`], { stdio: 'pipe' })
    return `sqlite3-backup (${err?.message || 'fallback'})`
  }
}

function verifySnapshotIntegrity(snapPath) {
  const snapDb = new DatabaseSync(snapPath, { readOnly: true })
  try {
    const row = snapDb.prepare('PRAGMA integrity_check;').get()
    const result = String(row?.integrity_check || '').trim().toLowerCase()
    if (result !== 'ok') {
      throw new Error(`SQLite snapshot integrity_check failed: ${result || 'empty'}`)
    }
    return result
  } finally {
    snapDb.close()
  }
}

async function gzipFile(srcPath, destPath) {
  await pipeline(
    fs.createReadStream(srcPath),
    zlib.createGzip({ level: 6 }),
    fs.createWriteStream(destPath)
  )
}

export async function runSqliteOssBackup(options = {}) {
  const baseHome = process.env.EASYREMOTE_HOME || path.join(os.homedir(), '.easyremote')
  const dbPath = path.resolve(String(options.dbPath || path.join(baseHome, 'polaris.sqlite')))
  const keepDays = Math.max(1, Number(options.keepDays ?? process.env.BACKUP_KEEP_DAYS ?? 30) || 30)
  const minKeep = Math.max(1, Number(options.minKeep ?? 3) || 3)
  const dryRun = Boolean(options.dryRun)
  const nowMs = Number(options.nowMs || Date.now())

  const ossCfg = resolveOssConfig(options.env || process.env)
  if (options.prefix) {
    const p = String(options.prefix).trim().replace(/^\/+/, '')
    ossCfg.backupPrefix = p ? (p.endsWith('/') ? p : `${p}/`) : ''
  }

  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found: ${dbPath}`)
  }
  if (!dryRun && !ossCfg.configured) {
    throw new Error(
      'OSS configuration missing: set OSS_BUCKET, OSS_REGION (or OSS_ENDPOINT), OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET'
    )
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-sqlite-bak-'))
  const stamp = formatUtcStamp(nowMs)
  const snapPath = path.join(tmpDir, `polaris-sqlite-${stamp}.sqlite`)
  const gzName = `polaris-sqlite-${stamp}.sqlite.gz`
  const gzPath = path.join(tmpDir, gzName)
  const objectKey = `${ossCfg.backupPrefix}${gzName}`

  try {
    const method = createConsistentSnapshot(dbPath, snapPath)
    const integrity = verifySnapshotIntegrity(snapPath)
    const rawBytes = fs.statSync(snapPath).size
    if (rawBytes <= 0) {
      throw new Error('SQLite snapshot is unexpectedly empty (0 bytes)')
    }

    await gzipFile(snapPath, gzPath)
    const gzipBytes = fs.statSync(gzPath).size
    if (gzipBytes <= 0) {
      throw new Error('Gzipped SQLite backup is unexpectedly empty (0 bytes)')
    }

    if (dryRun) {
      return {
        ok: true,
        oss: false,
        dryRun: true,
        method,
        integrity,
        dbPath,
        key: objectKey,
        rawBytes,
        gzipBytes,
        keepDays,
      }
    }

    await putObjectFile(ossCfg, {
      key: objectKey,
      filePath: gzPath,
      contentType: 'application/gzip',
    })

    const existing = await listObjects(ossCfg, { prefix: ossCfg.backupPrefix })
    const backupObjects = existing
      .filter((item) => /polaris-sqlite-\d{8}-\d{6}\.sqlite\.gz$/.test(item.key))
      .sort((a, b) => (a.key > b.key ? -1 : a.key < b.key ? 1 : 0))

    const cutoffMs = nowMs - keepDays * 86400 * 1000
    let pruned = 0
    for (let i = minKeep; i < backupObjects.length; i += 1) {
      const item = backupObjects[i]
      if (item.key === objectKey) continue
      const stampMs = parseStampFromKey(item.key)
      const parsedModMs = Number.isFinite(stampMs)
        ? stampMs
        : item.lastModified
          ? Date.parse(item.lastModified)
          : NaN
      if (Number.isFinite(parsedModMs) && parsedModMs < cutoffMs) {
        await deleteObject(ossCfg, item.key)
        pruned += 1
      }
    }

    return {
      ok: true,
      oss: true,
      method,
      integrity,
      bucket: ossCfg.bucket,
      internal: ossCfg.internal,
      key: objectKey,
      rawBytes,
      gzipBytes,
      totalBackups: backupObjects.length - pruned,
      pruned,
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function main() {
  const flags = parseFlags(process.argv.slice(2))
  if (flags['env-file']) {
    loadEnvFile(path.resolve(String(flags['env-file'])))
  }
  const result = await runSqliteOssBackup({
    dbPath: flags.db,
    prefix: flags.prefix,
    keepDays: flags['keep-days'],
    minKeep: flags['min-keep'],
    dryRun: Boolean(flags['dry-run']),
  })
  console.log(JSON.stringify(result))
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)
if (isCliEntry) {
  main().catch((err) => {
    console.error(`[backup-sqlite-oss] ${err?.message || err}`)
    process.exit(1)
  })
}
