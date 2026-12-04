import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { API_PATHS } from '../shared/protocol.mjs'
import {
  PRODUCTION_UPDATE_ED25519_PUBKEY_HEX,
  compareVersions,
  deriveEd25519PublicKeyHex,
  signUpdateManifest,
  verifyUpdateManifest,
} from '../shared/updateManifest.mjs'
import { loadCommercialExtension } from '../server/modules/commercialExtension.mjs'
import { createUpdateService } from '../server/modules/updateService.mjs'

const require = createRequire(import.meta.url)
const { createPolarisUpdater } = require('../electron/updater.cjs')

function generateTestKeypair() {
  const { privateKey } = crypto.generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const publicHex = deriveEd25519PublicKeyHex(privatePem)
  return { privatePem, publicHex }
}

async function testUpdateCryptoAndTamperRejection() {
  if (PRODUCTION_UPDATE_ED25519_PUBKEY_HEX) {
    assert.match(PRODUCTION_UPDATE_ED25519_PUBKEY_HEX, /^[a-f0-9]{64}$/, 'Embedded production pubkey must be 64-hex when configured')
  }

  assert.equal(compareVersions('1.0.0', '1.0.1'), -1)
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('4.10.0', '4.9.9'), 1)

  const { privatePem, publicHex } = generateTestKeypair()
  const dmgBytes = crypto.randomBytes(65536)
  const dmgSha256 = crypto.createHash('sha256').update(dmgBytes).digest('hex')

  const manifest = signUpdateManifest(
    {
      purpose: 'update',
      latestVersion: '1.0.2',
      minSupportedVersion: '1.0.0',
      releaseNotes: 'Test signed DMG release',
      downloadUrl: 'https://remote.example.com/downloads/Polaris-1.0.2.dmg',
      dmgSha256,
      publishedAt: 1796359999000,
    },
    privatePem
  )

  const valid = verifyUpdateManifest(manifest, { publicKeyHex: publicHex })
  assert.equal(valid.ok, true)

  // Missing public key -> fail-closed
  const missingKey = verifyUpdateManifest(manifest, { publicKeyHex: '' })
  assert.equal(missingKey.ok, false)
  assert.equal(missingKey.reason, 'missing-public-key')

  // Tampered signature -> rejected
  const tamperedSig = { ...manifest, signature: manifest.signature.replace(/^./, manifest.signature[0] === 'a' ? 'b' : 'a') }
  assert.equal(verifyUpdateManifest(tamperedSig, { publicKeyHex: publicHex }).ok, false)

  // Tampered dmgSha256 -> rejected
  const tamperedHash = { ...manifest, payload: { ...manifest.payload, dmgSha256: '0'.repeat(64) } }
  assert.equal(verifyUpdateManifest(tamperedHash, { publicKeyHex: publicHex }).ok, false)

  // Wrong purpose -> rejected
  assert.throws(() =>
    signUpdateManifest(
      {
        purpose: 'other',
        latestVersion: '1.0.2',
        minSupportedVersion: '1.0.0',
        releaseNotes: 'bad',
        downloadUrl: 'https://remote.example.com/downloads/Polaris-1.0.2.dmg',
        dmgSha256,
        publishedAt: 1796359999000,
      },
      privatePem
    )
  )

  // Non-HTTPS URL rejected in strict mode
  assert.throws(() =>
    signUpdateManifest(
      {
        purpose: 'update',
        latestVersion: '1.0.2',
        minSupportedVersion: '1.0.0',
        releaseNotes: 'insecure',
        downloadUrl: 'http://remote.example.com/downloads/Polaris-1.0.2.dmg',
        dmgSha256,
        publishedAt: 1796359999000,
      },
      privatePem
    )
  )

  // minSupportedVersion > latestVersion -> rejected
  assert.throws(() =>
    signUpdateManifest(
      {
        purpose: 'update',
        latestVersion: '1.0.0',
        minSupportedVersion: '1.1.0',
        releaseNotes: 'downgrade',
        downloadUrl: 'https://remote.example.com/downloads/Polaris-1.0.0.dmg',
        dmgSha256,
        publishedAt: 1796359999000,
      },
      privatePem
    )
  )

  console.log('[PASS] Update 1. Ed25519 manifest crypto & tamper/downgrade rejection')
}

async function testServerManifestEndpointsAndClientRangeResume() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-update-test-'))
  const prevHome = process.env.EASYREMOTE_HOME
  const prevSeed = process.env.EASYREMOTE_SEED_DEMO
  const prevAllowHttp = process.env.EASYREMOTE_ALLOW_HTTP_UPDATE_FOR_TESTS
  const prevTestPub = process.env.EASYREMOTE_TEST_UPDATE_PUBKEY_HEX

  const { privatePem, publicHex } = generateTestKeypair()
  const dmgData = crypto.randomBytes(128 * 1024)
  const dmgSha256 = crypto.createHash('sha256').update(dmgData).digest('hex')
  const adminToken = 'polaris-admin-test-secret-token'

  process.env.EASYREMOTE_HOME = tmpHome
  process.env.EASYREMOTE_SEED_DEMO = '0'
  process.env.EASYREMOTE_ALLOW_HTTP_UPDATE_FOR_TESTS = '1'
  process.env.EASYREMOTE_TEST_UPDATE_PUBKEY_HEX = publicHex

  const sendHttpJson = (res, status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }
  const readBodyJson = (req) =>
    new Promise((resolve) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        try {
          resolve(raw ? JSON.parse(raw) : {})
        } catch {
          resolve({})
        }
      })
    })

  const peersByClientId = new Map()
  const commercialExt = await loadCommercialExtension({
    authDeps: {
      peersByClientId,
      authToken: adminToken,
      sendJson: () => {},
      sendHttpJson,
      readBodyJson,
      onPeersUpdated: () => {},
    },
  })
  const authService = commercialExt.authService
  const updateService = createUpdateService({
    authToken: adminToken,
    readBodyJson,
    sendHttpJson,
  })

  const httpServer = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname
    if (pathname === '/downloads/Polaris-1.0.2.dmg' && req.method === 'GET') {
      const range = req.headers.range
      if (range) {
        const m = String(range).match(/^bytes=(\d+)-$/)
        const start = m ? Number(m[1]) : 0
        if (start >= dmgData.length) {
          res.writeHead(416)
          return res.end()
        }
        const slice = dmgData.subarray(start)
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${dmgData.length - 1}/${dmgData.length}`,
        })
        return res.end(slice)
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(dmgData.length),
      })
      return res.end(dmgData)
    }

    if (await updateService.handleHttpRoutes(req, res, pathname)) return
    if (
      (pathname === API_PATHS.AUTH_LOGIN || pathname === API_PATHS.AUTH_VERIFY) &&
      (await authService.handleAuthHttpRoutes(req, res, pathname, reqUrl))
    ) {
      return
    }
    sendHttpJson(res, 404, { ok: false })
  })

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    let userAccountToken = 'non-admin-user-token'
    if (commercialExt.authEnabled) {
      // Register normal account to ensure account token cannot publish manifests
      const regRes = await fetch(`${baseUrl}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'register',
          identifier: 'update_tester@example.com',
          password: 'password123',
          nickname: 'Tester',
        }),
      })
      const regJson = await regRes.json()
      assert.equal(regRes.status, 200)
      userAccountToken = regJson.account.token
    }

    // Initial GET -> 404 no-manifest
    const initManifestRes = await fetch(`${baseUrl}${API_PATHS.UPDATE_MANIFEST}`)
    assert.equal(initManifestRes.status, 404)

    const manifestV2 = signUpdateManifest(
      {
        purpose: 'update',
        latestVersion: '1.0.2',
        minSupportedVersion: '1.0.0',
        releaseNotes: 'Range resume + Ed25519 release',
        downloadUrl: `${baseUrl}/downloads/Polaris-1.0.2.dmg`,
        dmgSha256,
        publishedAt: 1796360005000,
      },
      privatePem,
      { allowHttpForTests: true }
    )

    // Publishing with normal user account token MUST be rejected (401)
    const userPubRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_UPDATE_PUBLISH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAccountToken}`,
      },
      body: JSON.stringify({ manifest: manifestV2 }),
    })
    assert.equal(userPubRes.status, 401)

    // Publishing with admin token succeeds (200)
    const adminPubRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_UPDATE_PUBLISH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ manifest: manifestV2 }),
    })
    assert.equal(adminPubRes.status, 200)

    // Replay older publishedAt -> 409 stale-published-at
    const staleManifest = signUpdateManifest(
      {
        purpose: 'update',
        latestVersion: '1.0.1',
        minSupportedVersion: '1.0.0',
        releaseNotes: 'Stale',
        downloadUrl: `${baseUrl}/downloads/Polaris-1.0.2.dmg`,
        dmgSha256,
        publishedAt: 1796360000000,
      },
      privatePem,
      { allowHttpForTests: true }
    )
    const staleRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_UPDATE_PUBLISH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ manifest: staleManifest }),
    })
    assert.equal(staleRes.status, 409)

    // Client updater check -> Range resume download from partial file -> SHA-256 verification
    const updaterHome = path.join(tmpHome, 'client-updates')
    fs.mkdirSync(updaterHome, { recursive: true })
    const partialDmgPath = path.join(updaterHome, 'Polaris-1.0.2.dmg')
    const partialSplit = 32768
    fs.writeFileSync(partialDmgPath, dmgData.subarray(0, partialSplit))

    const updater = createPolarisUpdater({
      currentVersion: '1.0.0',
      publicKeyHex: publicHex,
      paths: {
        baseDir: tmpHome,
        updatesDir: updaterHome,
        configPath: path.join(tmpHome, 'config.json'),
        statePath: path.join(updaterHome, 'update-state.json'),
        progressPath: path.join(updaterHome, 'update-progress.json'),
        lockPath: path.join(updaterHome, 'update-download.lock'),
        auditPath: path.join(updaterHome, 'update-audit.log'),
      },
    })

    const checkRes = await updater.checkForUpdates({
      endpoint: baseUrl,
      trigger: 'manual',
      allowHttpForTests: true,
    })
    assert.equal(checkRes.ok, true)
    assert.equal(checkRes.update.status, 'available')
    assert.equal(checkRes.update.latestVersion, '1.0.2')

    const dlRes = await updater.downloadUpdate({
      allowHttpForTests: true,
      skipCodesignForTests: true,
    })
    assert.equal(dlRes.ok, true)
    assert.equal(dlRes.update.download.phase, 'ready')

    const downloadedBytes = fs.readFileSync(partialDmgPath)
    assert.equal(Buffer.compare(downloadedBytes, dmgData), 0, 'Resumed DMG must match server bytes identically')
    console.log('[PASS] Update 2. Manifest API, admin-only publish, downgrade guard & client HTTP Range resume')
  } finally {
    httpServer.close()
    updateService.close()
    if (prevHome === undefined) delete process.env.EASYREMOTE_HOME
    else process.env.EASYREMOTE_HOME = prevHome
    if (prevSeed === undefined) delete process.env.EASYREMOTE_SEED_DEMO
    else process.env.EASYREMOTE_SEED_DEMO = prevSeed
    if (prevAllowHttp === undefined) delete process.env.EASYREMOTE_ALLOW_HTTP_UPDATE_FOR_TESTS
    else process.env.EASYREMOTE_ALLOW_HTTP_UPDATE_FOR_TESTS = prevAllowHttp
    if (prevTestPub === undefined) delete process.env.EASYREMOTE_TEST_UPDATE_PUBKEY_HEX
    else process.env.EASYREMOTE_TEST_UPDATE_PUBKEY_HEX = prevTestPub
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
}

await testUpdateCryptoAndTamperRejection()
await testServerManifestEndpointsAndClientRangeResume()

async function testServerlessGithubReleaseAutoUpdate() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-gh-update-'))
  const { privatePem, publicHex } = generateTestKeypair()
  const dmgData = crypto.randomBytes(32768)
  const dmgSha256 = crypto.createHash('sha256').update(dmgData).digest('hex')
  let mode = 'signed'

  const ghServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const base = `http://127.0.0.1:${ghServer.address().port}`
    if (reqUrl.pathname === '/repos/ehomekevin/polaris-remote/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (mode === 'signed') {
        res.end(
          JSON.stringify({
            tag_name: 'v1.0.7',
            html_url: 'https://github.com/ehomekevin/polaris-remote/releases/tag/v1.0.7',
            body: 'Signed release via GitHub asset',
            published_at: '2026-12-04T12:00:00Z',
            assets: [
              { name: 'manifest-1.0.7.json', browser_download_url: `${base}/assets/manifest-1.0.7.json` },
              { name: 'Polaris-1.0.7.dmg', browser_download_url: `${base}/assets/Polaris-1.0.7.dmg` },
            ],
          })
        )
      } else {
        res.end(
          JSON.stringify({
            tag_name: 'v1.0.8',
            html_url: 'https://github.com/ehomekevin/polaris-remote/releases/tag/v1.0.8',
            body: 'Unsigned community build',
            published_at: '2026-12-04T13:00:00Z',
            assets: [{ name: 'Polaris-1.0.8.dmg', browser_download_url: `${base}/assets/Polaris-1.0.8.dmg` }],
          })
        )
      }
      return
    }
    if (reqUrl.pathname === '/assets/manifest-1.0.7.json') {
      const signed = signUpdateManifest(
        {
          purpose: 'update',
          latestVersion: '1.0.7',
          minSupportedVersion: '1.0.0',
          releaseNotes: 'Signed GitHub release',
          downloadUrl: `${base}/assets/Polaris-1.0.7.dmg`,
          dmgSha256,
          publishedAt: 1796400000000,
        },
        privatePem,
        { allowHttpForTests: true }
      )
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(signed))
      return
    }
    if (reqUrl.pathname === '/assets/Polaris-1.0.7.dmg') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(dmgData.length) })
      res.end(dmgData)
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise((resolve) => ghServer.listen(0, '127.0.0.1', resolve))
  const ghBase = `http://127.0.0.1:${ghServer.address().port}`
  const updatesDir = path.join(tmpHome, 'updates')
  fs.mkdirSync(updatesDir, { recursive: true })
  const makeUpdater = (dirTag, ver = '1.0.0') =>
    createPolarisUpdater({
      currentVersion: ver,
      publicKeyHex: publicHex,
      paths: {
        baseDir: path.join(tmpHome, dirTag),
        updatesDir: path.join(tmpHome, dirTag, 'updates'),
        configPath: path.join(tmpHome, dirTag, 'config.json'),
        statePath: path.join(tmpHome, dirTag, 'updates', 'state.json'),
        progressPath: path.join(tmpHome, dirTag, 'updates', 'progress.json'),
        lockPath: path.join(tmpHome, dirTag, 'updates', 'lock'),
        auditPath: path.join(tmpHome, dirTag, 'updates', 'audit.log'),
      },
    })

  try {
    // Priority A: Signed manifest asset attached to GitHub Release -> verified & downloadable
    mode = 'signed'
    const upSigned = makeUpdater('signed')
    const rA = await upSigned.checkForUpdates({
      source: 'github',
      githubApiBaseUrl: ghBase,
      trigger: 'manual',
      allowHttpForTests: true,
    })
    assert.equal(rA.ok, true)
    assert.equal(rA.update.status, 'available')
    assert.equal(rA.update.source, 'github-signed')
    assert.equal(rA.update.verifiedSignature, true)
    assert.equal(rA.update.latestVersion, '1.0.7')
    const dlA = await upSigned.downloadUpdate({ allowHttpForTests: true, skipCodesignForTests: true })
    assert.equal(dlA.ok, true)

    // Priority B: Unsigned GitHub Release -> releaseUrl shown, in-app unsigned download blocked
    mode = 'unsigned'
    const upUnsigned = makeUpdater('unsigned')
    const rB = await upUnsigned.checkForUpdates({
      source: 'github',
      githubApiBaseUrl: ghBase,
      trigger: 'manual',
      allowHttpForTests: true,
    })
    assert.equal(rB.ok, true)
    assert.equal(rB.update.status, 'available')
    assert.equal(rB.update.source, 'github-release')
    assert.equal(rB.update.verifiedSignature, false)
    assert.equal(rB.update.latestVersion, '1.0.8')
    assert.equal(rB.update.releaseUrl, 'https://github.com/ehomekevin/polaris-remote/releases/tag/v1.0.8')
    const dlB = await upUnsigned.downloadUpdate({ allowHttpForTests: true, skipCodesignForTests: true })
    assert.equal(dlB.ok, false)

    console.log('[PASS] Update 3. Serverless GitHub Releases auto-update (signed asset vs unsigned Release link guard)')
  } finally {
    ghServer.close()
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
}

await testServerlessGithubReleaseAutoUpdate()
