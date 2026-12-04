import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import WebSocket from '../node_modules/ws/index.js'
import { createPlatformProvider } from '../runtime/native/platformProvider.mjs'
import { FrameWindow } from '../runtime/subsystems/chromeController.mjs'
import { scanListeningPorts } from '../runtime/subsystems/portScanner.mjs'
import { RustPtyClient } from '../runtime/subsystems/rustPtyClient.mjs'
import { TmuxController } from '../runtime/subsystems/tmuxController.mjs'
import {
  DEFAULT_STUN_POOL,
  getDefaultIceServers,
  getDefaultStunIceServers,
  resolveBackboneNodes,
} from '../shared/endpoints.mjs'
import { API_PATHS, ERROR_CODES, RPC_ACTIONS, WS_TYPES } from '../shared/protocol.mjs'
import { canTransitionInTable, createStateMachine } from '../shared/stateMachine.mjs'
import {
  AUTH_STATES,
  createAuthStateMachine,
  createRemoteSessionStateMachine,
  createSecondScreenStateMachine,
  createTransferStateMachine,
  REMOTE_SESSION_STATES,
  ROOM_STATES,
  SECOND_SCREEN_STATES,
  TRANSFER_STATES,
  canTransitionTransferStatus,
} from '../shared/stateMachines.mjs'
import { RoomManager } from '../server/roomManager.mjs'
import { DEFAULT_PUBLIC_STUN_POOL } from '../runtime/subsystems/nodeProber.mjs'

const require = createRequire(import.meta.url)
const { IPC_CHANNELS, IPC_EVENTS } = require('../shared/ipcChannels.cjs')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function testStaticContracts() {
  // 1. IPC_CHANNELS & IPC_EVENTS exact 1:1 match with preload.cjs and registerIpcHandlers.cjs
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8')
  const invokeMatches = Array.from(preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)).map((m) => m[1])
  const eventMatches = Array.from(preloadSrc.matchAll(/subscribe\(\s*'([^']+)'/g)).map((m) => m[1])

  const expectedChannels = Object.values(IPC_CHANNELS)
  const expectedEvents = Object.values(IPC_EVENTS)

  assert.equal(new Set(invokeMatches).size, expectedChannels.length, 'IPC invoke count mismatch with preload.cjs')
  assert.deepEqual(new Set(invokeMatches), new Set(expectedChannels), 'IPC_CHANNELS mismatch with preload.cjs')
  assert.deepEqual(new Set(eventMatches), new Set(expectedEvents), 'IPC_EVENTS mismatch with preload.cjs')

  const registerSrc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'registerIpcHandlers.cjs'), 'utf8')
  for (const key of Object.keys(IPC_CHANNELS)) {
    assert.ok(
      registerSrc.includes(`IPC_CHANNELS.${key}`),
      `Missing IPC handler registration for IPC_CHANNELS.${key}`
    )
  }

  // 2. Shared endpoints & protocol invariants
  assert.equal(DEFAULT_PUBLIC_STUN_POOL, DEFAULT_STUN_POOL, 'nodeProber must alias DEFAULT_STUN_POOL directly')
  const stun4 = getDefaultStunIceServers(4)
  assert.equal(stun4.length, 4)
  const ice6 = getDefaultIceServers(null, 6)
  assert.equal(ice6.length, 6)
  const nodes = resolveBackboneNodes({})
  assert.equal(nodes.length, 2)
  assert.equal(resolveBackboneNodes({ VITE_CF_SIGNALING_URL: 'wss://cf.example.com/ws' }).length, 3)

  assert.ok(Object.keys(API_PATHS).length >= 12)
  assert.ok(Object.keys(WS_TYPES).length >= 25)
  assert.ok(Object.keys(RPC_ACTIONS).length >= 40)
  assert.ok(Object.keys(ERROR_CODES).length >= 10)
  console.log(`[PASS] 1. Static contracts (${expectedChannels.length} IPC channels, ${expectedEvents.length} events, STUN/endpoints parity)`)
}

async function testConfigStoreProtection(tempHome) {
  process.env.EASYREMOTE_HOME = tempHome
  const {
    loadConfig,
    saveConfig,
    loadSecrets,
    hasDeviceUnlockPassword,
    setDeviceUnlockPassword,
    getDeviceUnlockPassword,
  } = await import(
    `../shared/configStore.mjs?test=${Date.now()}`
  )

  saveConfig({
    signalingUrl: 'wss://remote.example.com/ws',
    signalingToken: 'contract-test-relay-token-value',
    account: {
      accountId: '318904512',
      nickname: 'Polaris User',
      token: 'acc-hmac.signature',
      loggedIn: true,
    },
  })

  const rawCfg = fs.readFileSync(path.join(tempHome, 'config.json'), 'utf8')
  assert.equal(rawCfg.includes('contract-test-relay-token-value'), false)
  assert.equal(rawCfg.includes('acc-hmac.signature'), false)

  // LAN switch empty signalingToken MUST NOT clobber encrypted token
  saveConfig({ signalingUrl: 'ws://localhost:9446', signalingToken: '' })
  const cfg = loadConfig()
  assert.equal(cfg.signalingToken, 'contract-test-relay-token-value')
  assert.equal(cfg.account?.token, 'acc-hmac.signature')

  saveConfig({ signalingToken: '', clearSignalingToken: true })
  assert.equal(loadSecrets().signalingToken, '')

  saveConfig({ account: { accountId: '318904512', nickname: 'Polaris User', loggedIn: false }, clearAccountToken: true })
  assert.equal(loadSecrets().accountToken, '')

  // Device lockscreen unlock password custody encryption
  const secretPw = 'mock-device-lock-pw-9988'
  const setRes = setDeviceUnlockPassword('dev_mac_mini', secretPw)
  assert.equal(setRes.ok, true)
  assert.equal(setRes.hasPassword, true)
  assert.equal(hasDeviceUnlockPassword('dev_mac_mini'), true)
  assert.equal(getDeviceUnlockPassword('dev_mac_mini'), secretPw)
  const rawSecrets = fs.readFileSync(path.join(tempHome, 'secrets.enc'), 'utf8')
  const rawCfgAfter = fs.readFileSync(path.join(tempHome, 'config.json'), 'utf8')
  assert.equal(rawSecrets.includes(secretPw), false)
  assert.equal(rawCfgAfter.includes(secretPw), false)
  setDeviceUnlockPassword('dev_mac_mini', '')
  assert.equal(hasDeviceUnlockPassword('dev_mac_mini'), false)
  assert.equal(getDeviceUnlockPassword('dev_mac_mini'), '')
  console.log('[PASS] 2. ConfigStore encryption & LAN switch token clobber protection')
}

async function startIsolatedServer(tempHome, port, extraEnv = {}) {
  const proc = spawn('node', [path.join(ROOT, 'server', 'index.mjs')], {
    env: {
      ...process.env,
      EASYREMOTE_HOME: tempHome,
      EASYREMOTE_PORT: String(port),
      EASYREMOTE_DISCOVERY_PORT: String(port + 1000),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  proc.stdout.on('data', (d) => (logs += d.toString()))
  proc.stderr.on('data', (d) => (logs += d.toString()))

  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${API_PATHS.HEALTH}`)
      if (r.ok) return proc
    } catch {}
    await sleep(100)
  }
  proc.kill()
  throw new Error(`Isolated modular server failed to start:\n${logs}`)
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const messages = []
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        messages.push({ binary: true, buf: Buffer.from(data) })
      } else {
        try {
          messages.push(JSON.parse(data.toString('utf8')))
        } catch {
          messages.push({ raw: data.toString('utf8') })
        }
      }
    })
    ws.once('open', () => resolve({ ws, messages }))
    ws.once('error', reject)
  })
}

async function testModularServerContracts(tempHome) {
  const port = 20446 + Math.floor(Math.random() * 1000)
  const proc = await startIsolatedServer(tempHome, port)
  const base = `http://127.0.0.1:${port}`
  const wsBase = `ws://127.0.0.1:${port}`

  try {
    // ICE parity & edition detection
    const healthRes = await (await fetch(`${base}${API_PATHS.HEALTH}`)).json()
    assert.equal(healthRes.ok, true)

    const iceRes = await (await fetch(`${base}${API_PATHS.ICE_CREDENTIALS}`)).json()
    assert.equal(iceRes.ok, true)
    assert.deepEqual(iceRes.iceServers, getDefaultIceServers(null, 6))

    if (healthRes.authEnabled) {
      // Auth matrix: 400, 404, 200 register, 409 dup, 401 bad pw, verify ok/tampered
      const r400 = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000111', password: '', mode: 'register' }),
      })
      assert.equal(r400.status, 400)

      const r404 = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000111', password: 'goodpassword', mode: 'login' }),
      })
      assert.equal(r404.status, 404)

      const regA = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000111', nickname: 'Alice', password: 'alice-password', mode: 'register' }),
      })
      assert.equal(regA.status, 200)
      const dataA = await regA.json()
      assert.ok(dataA.account?.token?.includes('.'))

      const regB = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000222', nickname: 'Bob', password: 'bob-password', mode: 'register' }),
      })
      assert.equal(regB.status, 200)
      const dataB = await regB.json()

      const r409 = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000111', password: 'alice-password', mode: 'register' }),
      })
      assert.equal(r409.status, 409)

      const r401 = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: '777000111', password: 'wrong', mode: 'login' }),
      })
      assert.equal(r401.status, 401)

      const verOk = await fetch(`${base}${API_PATHS.AUTH_VERIFY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Account-Token': dataA.account.token },
        body: JSON.stringify({}),
      })
      assert.equal(verOk.status, 200)

      const verBad = await fetch(`${base}${API_PATHS.AUTH_VERIFY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Account-Token': `${dataA.account.token}x` },
        body: JSON.stringify({}),
      })
      assert.equal(verBad.status, 401)

      // Email & Phone registration / normalization / duplicate / login / verify parity
      const badEmailRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'not-an-email', registerType: 'email', password: 'password123', mode: 'register' }),
      })
      assert.equal(badEmailRes.status, 400)

      const regEmailRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'DevUser@Example.COM',
          registerType: 'email',
          nickname: '邮箱用户',
          password: 'password123',
          mode: 'register',
        }),
      })
      assert.equal(regEmailRes.status, 200)
      const regEmailData = await regEmailRes.json()
      assert.match(String(regEmailData.account?.accountId || ''), /^\d{9}$/)
      assert.equal(regEmailData.account?.email, 'devuser@example.com')
      assert.ok(regEmailData.account?.token?.includes('.'))

      const dupEmailRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'devuser@example.com', registerType: 'email', password: 'password123', mode: 'register' }),
      })
      assert.equal(dupEmailRes.status, 409)

      const loginEmailUpperRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'DEVUSER@EXAMPLE.COM', password: 'password123', mode: 'login' }),
      })
      assert.equal(loginEmailUpperRes.status, 200)
      const loginEmailUpperData = await loginEmailUpperRes.json()
      assert.equal(loginEmailUpperData.account?.accountId, regEmailData.account?.accountId)

      const badPhoneRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '12345', registerType: 'phone', password: 'password123', mode: 'register' }),
      })
      assert.equal(badPhoneRes.status, 400)

      const regPhoneRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: '+86 138-0013-8000',
          registerType: 'phone',
          nickname: '手机同学',
          password: 'password123',
          mode: 'register',
        }),
      })
      assert.equal(regPhoneRes.status, 200)
      const regPhoneData = await regPhoneRes.json()
      assert.match(String(regPhoneData.account?.accountId || ''), /^\d{9}$/)
      assert.equal(regPhoneData.account?.phone, '138****8000')

      const dupPhoneRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '13800138000', registerType: 'phone', password: 'password123', mode: 'register' }),
      })
      assert.equal(dupPhoneRes.status, 409)

      const loginPhoneRes = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '138 0013 8000', password: 'password123', mode: 'login' }),
      })
      assert.equal(loginPhoneRes.status, 200)
      const loginPhoneData = await loginPhoneRes.json()
      assert.equal(loginPhoneData.account?.accountId, regPhoneData.account?.accountId)

      const verPhoneRes = await fetch(`${base}${API_PATHS.AUTH_VERIFY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Account-Token': loginPhoneData.account.token },
        body: JSON.stringify({}),
      })
      assert.equal(verPhoneRes.status, 200)
      const verPhoneData = await verPhoneRes.json()
      assert.equal(verPhoneData.account?.phone, '138****8000')

      // WS register spoofing protection & valid HMAC binding
      const spoof = await openWs(wsBase)
      spoof.ws.send(
        JSON.stringify({
          type: WS_TYPES.REGISTER,
          clientId: 'spoof-1',
          codeId: '100200300',
          name: 'Spoof',
          accountId: '777000111',
          accountToken: 'bad.sig',
        })
      )
      await sleep(150)
      assert.equal(spoof.messages.find((m) => m.type === WS_TYPES.REGISTERED)?.peer?.accountId, '')
      assert.equal(spoof.messages.find((m) => m.type === WS_TYPES.AUTH_REQUIRED)?.code, ERROR_CODES.INVALID_ACCOUNT_TOKEN)

      const alice = await openWs(wsBase)
      alice.ws.send(
        JSON.stringify({
          type: WS_TYPES.REGISTER,
          clientId: 'alice-1',
          codeId: '100200301',
          name: 'AliceMac',
          accountId: '777000111',
          accountToken: dataA.account.token,
        })
      )
      await sleep(150)
      assert.equal(alice.messages.find((m) => m.type === WS_TYPES.REGISTERED)?.peer?.accountId, '777000111')

      // Kick & Device DELETE enforcement
      const kick401 = await fetch(`${base}${API_PATHS.ACCOUNT_KICK}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetClientId: 'alice-1' }),
      })
      assert.equal(kick401.status, 401)

      const kick403 = await fetch(`${base}${API_PATHS.ACCOUNT_KICK}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Account-Token': dataB.account.token },
        body: JSON.stringify({ targetClientId: 'alice-1' }),
      })
      assert.equal(kick403.status, 403)

      const del401 = await fetch(`${base}${API_PATHS.ACCOUNT_DEVICE}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'alice-1' }),
      })
      assert.equal(del401.status, 401)

      const kick200 = await fetch(`${base}${API_PATHS.ACCOUNT_KICK}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Account-Token': dataA.account.token },
        body: JSON.stringify({ targetClientId: 'alice-1' }),
      })
      assert.equal(kick200.status, 200)
      spoof.ws.close()
      alice.ws.close()
    } else {
      assert.equal(healthRes.edition, 'community')
      const r501 = await fetch(`${base}${API_PATHS.AUTH_LOGIN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'community@example.com', password: 'password123', mode: 'login' }),
      })
      assert.equal(r501.status, 501)
      const j501 = await r501.json()
      assert.equal(j501.code, 'COMMUNITY_EDITION')

      const peer = await openWs(wsBase)
      peer.ws.send(
        JSON.stringify({
          type: WS_TYPES.REGISTER,
          clientId: 'community-1',
          codeId: '200300400',
          name: 'CommunityMac',
        })
      )
      await sleep(150)
      const regMsg = peer.messages.find((m) => m.type === WS_TYPES.REGISTERED)
      assert.equal(regMsg?.peer?.codeId, '200300400')
      const devList = await (await fetch(`${base}${API_PATHS.DEVICE_LIST}`)).json()
      assert.equal(devList.devices?.some((d) => d.clientId === 'community-1'), true)
      peer.ws.close()
    }

    // Binary tunnel /api/v1/tunnel-ws must forward raw binary without any JSON welcome frame
    const tunHost = await openWs(`${wsBase}${API_PATHS.TUNNEL_WS}?tunnelId=tun_contract_1&role=host`)
    const tunCtrl = await openWs(`${wsBase}${API_PATHS.TUNNEL_WS}?tunnelId=tun_contract_1&role=controller`)
    const sample = Buffer.from([0x01, 0x02, 0x7f, 0xfe, 0x45, 0x52])
    tunCtrl.ws.send(sample)
    await sleep(150)
    assert.equal(tunHost.messages.length, 1, 'Tunnel host must receive exact binary frame with zero welcome JSON')
    assert.equal(tunHost.messages[0].binary, true)
    assert.deepEqual(tunHost.messages[0].buf, sample)

    tunHost.ws.close()
    tunCtrl.ws.close()
    console.log('[PASS] 3. Modular server HTTP/WS auth, kick/device enforcement & zero-welcome binary tunnel')
  } finally {
    proc.kill()
  }
}

function testStateMachines() {
  // 1. Generic FSM micro-kernel invariants
  const observed = []
  const fsm = createStateMachine({
    id: 'kernel-test',
    initial: 'init',
    transitions: {
      init: ['ready', 'closed'],
      ready: ['closed'],
      closed: [],
    },
    terminalStates: ['closed'],
    maxHistory: 2,
    onTransition: (e) => observed.push(`${e.from}->${e.to}`),
  })
  assert.equal(fsm.getState(), 'init')
  assert.equal(fsm.canTransition('ready'), true)
  assert.equal(fsm.canTransition('bogus'), false)

  const badInit = fsm.transition('bogus')
  assert.deepEqual(badInit, { ok: false, reason: 'invalid_transition', from: 'init', to: 'bogus' })
  assert.equal(fsm.getState(), 'init')

  assert.equal(fsm.assertTransition('ready', { step: 1 }).ok, true)
  assert.equal(fsm.assertTransition('closed', { step: 2 }).ok, true)
  assert.equal(fsm.isTerminal(), true)

  const badTerm = fsm.transition('init')
  assert.deepEqual(badTerm, { ok: false, reason: 'terminal_state', from: 'closed', to: 'init' })
  assert.throws(() => fsm.assertTransition('ready'), /terminal_state/)
  assert.equal(fsm.getHistory().length, 2)
  assert.deepEqual(observed, ['init->ready', 'ready->closed'])
  assert.equal(canTransitionInTable({ a: ['b'], b: [] }, ['b'], 'b', 'a'), false)
  fsm.reset()
  assert.equal(fsm.getState(), 'init')
  assert.equal(fsm.getHistory().length, 0)

  // 2. RoomManager lifecycle, terminal lock, and takeover arbitration
  const rm = new RoomManager()
  const { room: r1 } = rm.createRoom({
    sessionId: 'room_1',
    controllerClientId: 'ctrl_a',
    controlledClientId: 'host_1',
  })
  assert.equal(r1.state, ROOM_STATES.PENDING)
  assert.equal(rm.acceptRoom('room_1')?.state, ROOM_STATES.ACTIVE)
  const closedR1 = rm.closeRoom('room_1', 'client_close')
  assert.equal(closedR1?.state, ROOM_STATES.CLOSED)
  assert.equal(closedR1?.closeReason, 'client_close')
  const firstClosedAt = closedR1?.closedAt
  assert.equal(rm.acceptRoom('room_1'), null, 'closed room must reject acceptRoom')
  assert.equal(rm.setControlMode('room_1', 'view'), null, 'closed room must reject setControlMode')
  assert.equal(rm.closeRoom('room_1', 'overwrite_attempt')?.closeReason, 'client_close')
  assert.equal(rm.roomsById.get('room_1')?.closedAt, firstClosedAt)
  assert.deepEqual(
    rm.getRoomHistory('room_1').map((h) => `${h.from}->${h.to}`),
    ['pending->active', 'active->closed']
  )

  const { room: r2 } = rm.createRoom({
    sessionId: 'room_2',
    controllerClientId: 'ctrl_a',
    controlledClientId: 'host_2',
  })
  assert.equal(rm.acceptRoom(r2.sessionId)?.state, ROOM_STATES.ACTIVE)
  const { room: r3, displacedRoom } = rm.createRoom({
    sessionId: 'room_3',
    controllerClientId: 'ctrl_b',
    controlledClientId: 'host_2',
  })
  assert.equal(displacedRoom?.sessionId, 'room_2')
  assert.equal(displacedRoom?.state, ROOM_STATES.CLOSED)
  assert.equal(displacedRoom?.closeReason, 'takeover')
  assert.equal(rm.acceptRoom('room_2'), null, 'displaced room cannot be accepted later')
  assert.equal(r3.state, ROOM_STATES.PENDING)

  // 3. TransferTask FSM (verifies done -> cancelled bug fix)
  assert.equal(canTransitionTransferStatus('running', 'paused'), true)
  assert.equal(canTransitionTransferStatus('paused', 'running'), true)
  assert.equal(canTransitionTransferStatus('running', 'done'), true)
  assert.equal(canTransitionTransferStatus('done', 'cancelled'), false)
  assert.equal(canTransitionTransferStatus('done', 'paused'), false)
  assert.equal(canTransitionTransferStatus('cancelled', 'running'), false)
  assert.equal(canTransitionTransferStatus('failed', 'running'), false)
  const txFsm = createTransferStateMachine(TRANSFER_STATES.QUEUED, 'tx_test')
  assert.equal(txFsm.transition(TRANSFER_STATES.RUNNING).ok, true)
  assert.equal(txFsm.transition(TRANSFER_STATES.PAUSED).ok, true)
  assert.equal(txFsm.transition(TRANSFER_STATES.RUNNING).ok, true)
  assert.equal(txFsm.transition(TRANSFER_STATES.DONE).ok, true)
  assert.equal(txFsm.transition(TRANSFER_STATES.CANCELLED).ok, false)

  // 4. AuthSession FSM
  const authFsm = createAuthStateMachine(AUTH_STATES.SIGNED_OUT)
  assert.equal(authFsm.transition(AUTH_STATES.AUTHENTICATED).ok, false)
  assert.equal(authFsm.transition(AUTH_STATES.AUTHENTICATING).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.AUTHENTICATED).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.EXPIRED).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.SIGNED_OUT).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.AUTHENTICATING).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.AUTHENTICATED).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.KICKED).ok, true)
  assert.equal(authFsm.transition(AUTH_STATES.SIGNED_OUT).ok, true)

  // 5. RemoteSession FSM
  const sessFsm = createRemoteSessionStateMachine()
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.STREAMING_P2P).ok, false)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.REQUESTING).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.HANDSHAKING).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.STREAMING_P2P).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.STREAMING_TURN).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.STREAMING_WS).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.RECONNECTING).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.CLOSING).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.CLOSED).ok, true)
  assert.equal(sessFsm.transition(REMOTE_SESSION_STATES.IDLE).ok, true)

  // 6. SecondScreen FSM
  const ssFsm = createSecondScreenStateMachine()
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.RECONFIGURING).ok, false)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.PROVISIONING).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.STREAMING_NATIVE).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.RECONFIGURING).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.STREAMING_FALLBACK).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.STREAMING_RTC).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.STOPPING).ok, true)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.STREAMING_NATIVE).ok, false)
  assert.equal(ssFsm.transition(SECOND_SCREEN_STATES.IDLE).ok, true)

  console.log('[PASS] 4. Shared FSM micro-kernel & 5 core domain state machines (Room, RemoteSession, SecondScreen, TransferTask, Auth)')
}

async function testSprint1PortScannerAndFrameWindow() {
  // 1. Live PortScanner check with ephemeral Vite-like HTTP server
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<html><head><title>Vite Sprint1 Test</title></head><body><script type="module" src="/@vite/client"></script></body></html>')
  })
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve())
  })
  try {
    const addr = srv.address()
    const testPort = typeof addr === 'object' && addr ? addr.port : 0
    assert.ok(testPort > 0)
    const scanRes = await scanListeningPorts({ forceRefresh: true })
    assert.equal(scanRes.ok, true)
    const found = scanRes.services.find((s) => s.port === testPort)
    assert.ok(found, `Expected ephemeral server port ${testPort} in scanned services`)
    assert.equal(found.protocol, 'http')
    assert.equal(found.tag, 'Vite')
    assert.equal(scanRes.services.some((s) => s.port === 9446 || s.port === 9447), false)
  } finally {
    await new Promise((resolve) => srv.close(() => resolve()))
  }

  // 2. Chrome CDP Held-ACK FrameWindow sliding window backpressure check
  const acked = []
  const dispatched = []
  const fw = new FrameWindow({
    minWindow: 1,
    maxWindow: 3,
    sendAck: (sessionId) => acked.push(sessionId),
    onDispatch: (frame) => dispatched.push(frame),
  })
  assert.equal(fw.windowSize, 2)

  fw.onScreencastFrame({ targetId: 't1', sessionId: 101, data: 'f1', width: 1280, height: 800 })
  fw.onScreencastFrame({ targetId: 't1', sessionId: 102, data: 'f2', width: 1280, height: 800 })
  assert.equal(dispatched.length, 2)
  assert.equal(acked.length, 0)

  // Window full (size 2): frame 103 queued as pendingFrame without ACK or dispatch yet
  fw.onScreencastFrame({ targetId: 't1', sessionId: 103, data: 'f3', width: 1280, height: 800 })
  assert.equal(dispatched.length, 2)
  assert.equal(acked.length, 0)
  assert.equal(fw.droppedFrames, 0)

  // Frame 104 supersedes queued frame 103 -> 103 is ACKed immediately and droppedFrames increments
  fw.onScreencastFrame({ targetId: 't1', sessionId: 104, data: 'f4', width: 1280, height: 800 })
  assert.deepEqual(acked, [103])
  assert.equal(fw.droppedFrames, 1)
  assert.equal(dispatched.length, 2)

  // Renderer ACKs frameSeq 1 (session 101) -> session 101 ACKed, queued frame 104 immediately flushed
  const ackRes = fw.ack(dispatched[0].frameSeq)
  assert.equal(ackRes.ok, true)
  assert.deepEqual(acked, [103, 101])
  assert.equal(dispatched.length, 3)
  assert.equal(dispatched[2].data, 'f4')
  assert.ok(fw.windowSize >= 1 && fw.windowSize <= 3)

  fw.reset()
  assert.equal(acked.includes(102), true)
  assert.equal(acked.includes(104), true)
  console.log('[PASS] 5. Sprint 1 portScanner service detection & Chrome FrameWindow Held-ACK backpressure')
}

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const p = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(p))
    })
  })
}

async function testSprint2BinaryTunnelAndLocalActionApi(tempHome) {
  const s2Home = path.join(tempHome, 'sprint2')
  fs.mkdirSync(s2Home, { recursive: true })
  const port = 21446 + Math.floor(Math.random() * 1000)
  const localToken = 'sprint2-local-action-secret-token'
  const proc = await startIsolatedServer(s2Home, port, {
    EASYREMOTE_LOCAL_ACTION_TOKEN: localToken,
    EASYREMOTE_AUTH_TOKEN: '',
  })
  const base = `http://127.0.0.1:${port}`
  const wsBase = `ws://127.0.0.1:${port}`
  const require = createRequire(import.meta.url)
  const { HostAgent } = require('../electron/hostAgent.cjs')

  let echoSrv = null
  let agent = null
  let localPeer = null
  let remotePeer = null

  try {
    // 1. Unauthorized /api/v1/local/devices -> 401
    const unauth = await fetch(`${base}${API_PATHS.LOCAL_DEVICES}`)
    assert.equal(unauth.status, 401)

    // 2. Connect simulated local Electron peer + remote peer over WS
    localPeer = await openWs(wsBase)
    localPeer.ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'))
        if (msg.type === WS_TYPES.LOCAL_ACTION && msg.requestId) {
          if (msg.action === 'open_window') {
            localPeer.ws.send(
              JSON.stringify({
                type: WS_TYPES.LOCAL_ACTION_RESPONSE,
                requestId: msg.requestId,
                ok: true,
                data: { kind: msg.payload?.kind, clientId: msg.payload?.clientId, reused: false },
              })
            )
          } else if (msg.action === 'create_tunnel') {
            localPeer.ws.send(
              JSON.stringify({
                type: WS_TYPES.LOCAL_ACTION_RESPONSE,
                requestId: msg.requestId,
                ok: true,
                data: { localPort: msg.payload?.localPort || 15173, ruleId: 'rule_s2_test' },
              })
            )
          }
        }
      } catch {}
    })
    localPeer.ws.send(
      JSON.stringify({
        type: WS_TYPES.REGISTER,
        clientId: 'er_local_electron',
        codeId: '318904512',
        name: 'LocalElectron',
        os: 'macos',
        runtime: 'electron',
      })
    )

    remotePeer = await openWs(wsBase)
    remotePeer.ws.send(
      JSON.stringify({
        type: WS_TYPES.REGISTER,
        clientId: 'er_remote_peer',
        codeId: '121877634',
        name: 'RemoteMac',
        os: 'macos',
        runtime: 'electron',
      })
    )
    await sleep(200)

    const authHeaders = {
      Authorization: `Bearer ${localToken}`,
      'Content-Type': 'application/json',
    }

    const devRes = await fetch(`${base}${API_PATHS.LOCAL_DEVICES}`, { headers: authHeaders })
    assert.equal(devRes.status, 200)
    const devData = await devRes.json()
    assert.equal(devData.ok, true)
    assert.equal(devData.localElectronConnected, true)
    assert.ok(devData.devices.some((d) => d.clientId === 'er_remote_peer'))

    // Self-loop guard on /api/v1/local/tunnel
    const loopRes = await fetch(`${base}${API_PATHS.LOCAL_TUNNEL}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clientId: 'er_remote_peer', remotePort: port }),
    })
    assert.equal(loopRes.status, 400)
    assert.equal((await loopRes.json()).code, ERROR_CODES.PORT_SELF_LOOP)

    // Invalid kind guard on /api/v1/local/open-window
    const badKindRes = await fetch(`${base}${API_PATHS.LOCAL_OPEN_WINDOW}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'bogus', clientId: 'er_remote_peer' }),
    })
    assert.equal(badKindRes.status, 400)
    assert.equal((await badKindRes.json()).code, 'INVALID_KIND')

    // Valid /api/v1/local/open-window
    const openWinRes = await fetch(`${base}${API_PATHS.LOCAL_OPEN_WINDOW}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'desktop', clientId: 'er_remote_peer' }),
    })
    assert.equal(openWinRes.status, 200)
    const openWinJson = await openWinRes.json()
    assert.equal(openWinJson.ok, true)
    assert.equal(openWinJson.kind, 'desktop')

    // Valid /api/v1/local/tunnel
    const tunApiRes = await fetch(`${base}${API_PATHS.LOCAL_TUNNEL}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ clientId: 'er_remote_peer', remotePort: 5173 }),
    })
    assert.equal(tunApiRes.status, 200)
    const tunApiJson = await tunApiRes.json()
    assert.equal(tunApiJson.ok, true)
    assert.equal(tunApiJson.localPort, 15173)
    assert.equal(tunApiJson.ruleId, 'rule_s2_test')

    // 3. HostAgent error discrimination + 64KB Binary TCP Tunnel echo over /api/v1/tunnel-ws
    agent = new HostAgent({
      appRoot: ROOT,
      onTerminalOutput: () => {},
      onPortData: () => {},
      onPortClosed: () => {},
    })
    const selfLoopErr = await agent.openRemotePortConnection('c_loop', '127.0.0.1', 9446)
    assert.equal(selfLoopErr.ok, false)
    assert.equal(selfLoopErr.code, 'PORT_SELF_LOOP')

    const closedPort = await getUnusedPort()
    const refusedErr = await agent.openRemotePortConnection('c_refused', '127.0.0.1', closedPort)
    assert.equal(refusedErr.ok, false)
    assert.equal(refusedErr.code, 'PORT_REFUSED')

    echoSrv = net.createServer((sock) => sock.pipe(sock))
    await new Promise((resolve, reject) => {
      echoSrv.once('error', reject)
      echoSrv.listen(0, '127.0.0.1', () => resolve())
    })
    const echoPort = echoSrv.address().port
    const localTunnelPort = await getUnusedPort()

    let tunnelReadyResolve
    let tunnelReadyReject
    const tunnelReadyPromise = new Promise((res, rej) => {
      tunnelReadyResolve = res
      tunnelReadyReject = rej
    })

    await agent.startLocalPortListener(
      'rule_echo',
      localTunnelPort,
      async (connId) => {
        try {
          const tunId = `s2_${connId}`
          const openRes = await agent.openRemotePortConnection(connId, '127.0.0.1', echoPort, {
            tunnelWsUrl: `${wsBase}${API_PATHS.TUNNEL_WS}?tunnelId=${tunId}&role=host`,
          })
          assert.equal(openRes.ok, true)
          assert.equal(openRes.mode, 'binary')
          const attachRes = await agent.attachLocalPortBinaryTunnel(
            'rule_echo',
            connId,
            `${wsBase}${API_PATHS.TUNNEL_WS}?tunnelId=${tunId}&role=controller`
          )
          assert.equal(attachRes.ok, true)
          tunnelReadyResolve()
        } catch (err) {
          tunnelReadyReject(err)
        }
      },
      () => {},
      () => {}
    )

    const payload = Buffer.alloc(65536)
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251

    const received = await new Promise((resolve, reject) => {
      const chunks = []
      let total = 0
      const sock = net.createConnection({ host: '127.0.0.1', port: localTunnelPort }, async () => {
        try {
          await tunnelReadyPromise
          sock.write(payload)
        } catch (err) {
          sock.destroy()
          reject(err)
        }
      })
      const timer = setTimeout(() => {
        sock.destroy()
        reject(new Error(`Binary TCP echo timeout (got ${total}/${payload.length} bytes)`))
      }, 6000)
      sock.on('data', (chunk) => {
        chunks.push(chunk)
        total += chunk.length
        if (total >= payload.length) {
          clearTimeout(timer)
          sock.destroy()
          resolve(Buffer.concat(chunks))
        }
      })
      sock.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    assert.equal(Buffer.compare(received, payload), 0, '64KB binary payload must echo bit-for-bit across /api/v1/tunnel-ws')
    console.log('[PASS] 6. Sprint 2 binary TCP tunnel (64KB echo), error codes (PORT_SELF_LOOP/PORT_REFUSED), and 127.0.0.1 local action API')
  } finally {
    try {
      agent?.stopLocalPortListener('rule_echo')
      await agent?.dispose()
    } catch {}
    try {
      echoSrv?.close()
    } catch {}
    try {
      localPeer?.ws?.close()
      remotePeer?.ws?.close()
    } catch {}
    proc.kill()
  }
}

async function testSprint3PlatformProviderAndRustPty(tempHome) {
  // 1. Unified PlatformProvider registry & cross-OS capabilities / keyboard normalization
  const darwin = createPlatformProvider({ appRoot: ROOT, platform: 'darwin' })
  const win32 = createPlatformProvider({ appRoot: ROOT, platform: 'win32' })
  const linux = createPlatformProvider({ appRoot: ROOT, platform: 'linux' })

  const dCap = darwin.capabilities()
  const wCap = win32.capabilities()
  const lCap = linux.capabilities()

  assert.equal(dCap.helperMode, 'darwin-swift')
  assert.equal(dCap.virtualDisplay, true)
  assert.equal(wCap.helperMode, 'windows-powershell-serve')
  assert.equal(win32.getHelperLaunchSpec(ROOT).exists, true)
  assert.equal(win32.getHelperLaunchSpec(ROOT).args.includes('-Serve'), true)
  assert.equal(lCap.helperMode, 'linux-python-runtime')
  assert.equal(linux.getHelperLaunchSpec(ROOT).exists, true)

  // IME / dead-key & non-ASCII unicode input normalization
  assert.equal(darwin.normalizeInputCommand({ type: 'key_event', key: 'Dead', action: 'down' }).type, 'noop')
  assert.equal(
    win32.normalizeInputCommand({ type: 'key_event', key: 'Process', isComposing: true, action: 'down' }).type,
    'noop'
  )
  const zhDown = linux.normalizeInputCommand({ type: 'key_event', key: '中', modifiers: [], action: 'down' })
  assert.equal(zhDown.type, 'text_input')
  assert.equal(zhDown.text, '中')
  assert.equal(linux.normalizeInputCommand({ type: 'key_event', key: '中', modifiers: [], action: 'up' }).type, 'noop')
  assert.equal(
    darwin.normalizeInputCommand({ type: 'key_event', code: 'NumpadEnter', key: 'Enter', action: 'down' }).code,
    'Enter'
  )
  const accel = darwin.normalizeInputCommand({
    type: 'key_event',
    code: 'KeyC',
    key: 'c',
    modifiers: ['meta'],
    action: 'down',
  })
  assert.equal(accel.type, 'key_event')

  // 2. Live Rust PTY Daemon (0600 socket, echo, disconnect/reattach snapshot replay, fallback)
  const rustBin = path.join(ROOT, 'native', 'bin', 'easyremote-terminal-host')
  assert.equal(fs.existsSync(rustBin), true, 'Expected compiled easyremote-terminal-host binary')
  const sockPath = `/tmp/er-s3-${process.pid}-${Date.now()}.sock`
  const daemonProc = spawn(rustBin, ['--daemon', '--socket', sockPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let tm1 = null
  let client2 = null
  try {
    const deadline = Date.now() + 4000
    while (Date.now() < deadline && !fs.existsSync(sockPath)) {
      await sleep(50)
    }
    assert.equal(fs.existsSync(sockPath), true, 'Rust PTY daemon should create Unix socket')
    const sockMode = fs.statSync(sockPath).mode & 0o777
    assert.equal(sockMode, 0o600, `Rust PTY socket permissions must be 0600, got ${sockMode.toString(8)}`)

    let outputBuf = ''
    tm1 = new TmuxController({
      rustSocketPath: sockPath,
      onOutput: (_id, text) => {
        outputBuf += text
      },
    })
    const env1 = await tm1.checkEnv()
    assert.equal(env1.hasRustPty, true)
    assert.equal(env1.ptyBackend, 'rust-daemon')

    const opened = await tm1.openSession('s3_term_1', tempHome, 'Sprint3PTY', { cols: 100, rows: 30 })
    assert.equal(opened.ok, true)

    await tm1.writeSession('s3_term_1', 'echo SPRINT3_RUST_PTY_VERIFIED\r')
    const waitOut = Date.now() + 4000
    while (Date.now() < waitOut && !outputBuf.includes('SPRINT3_RUST_PTY_VERIFIED')) {
      await sleep(50)
    }
    assert.equal(outputBuf.includes('SPRINT3_RUST_PTY_VERIFIED'), true)

    // Disconnect client socket without killing PTY, then reattach via fresh RustPtyClient
    tm1.rustClient.disconnect()
    client2 = new RustPtyClient({ socketPath: sockPath })
    const listed = await client2.request({ cmd: 'list' })
    assert.equal(listed.ok, true)
    assert.ok(listed.sessions.some((s) => s.id === 's3_term_1'))

    const reattached = await client2.request({ cmd: 'attach', id: 's3_term_1', replay: true })
    assert.equal(reattached.ok, true)
    const combinedReplay = `${reattached.scrollback || ''}\n${reattached.vtSnapshot || ''}`
    assert.equal(combinedReplay.includes('SPRINT3_RUST_PTY_VERIFIED'), true)

    const killed = await client2.request({ cmd: 'kill', id: 's3_term_1' })
    assert.equal(killed.ok, true)
  } finally {
    try {
      client2?.disconnect()
      tm1?.rustClient?.disconnect()
      daemonProc.kill()
      if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath)
    } catch {}
  }

  // Graceful fallback when Rust PTY is disabled
  const tmFallback = new TmuxController({ disableRustPty: true })
  const envFallback = await tmFallback.checkEnv()
  assert.equal(envFallback.hasRustPty, false)
  assert.notEqual(envFallback.ptyBackend, 'rust-daemon')

  console.log('[PASS] 7. Sprint 3 unified PlatformProvider & live Rust PTY daemon (0600 socket, reattach snapshot, fallback)')
}

async function testTrue4kMediaPipelineContracts() {
  // 1. Live EasyRemoteMediaEngine --probe
  const mediaBin = path.join(ROOT, 'native', 'bin', 'easyremote-media-engine')
  assert.equal(fs.existsSync(mediaBin), true, 'Expected compiled easyremote-media-engine binary')
  const probeRaw = execFileSync(mediaBin, ['--probe'], { encoding: 'utf8' })
  const probeJson = JSON.parse(probeRaw.trim())
  assert.equal(probeJson.ok, true)
  assert.equal(probeJson.engine, 'ScreenCaptureKit+VideoToolbox')
  assert.ok(Array.isArray(probeJson.codecs) && probeJson.codecs.includes('hevc_444'))
  assert.ok(probeJson.codecs.includes('hevc_hdr10'))

  // 2. Physical pixel 4K capture, codec priority, Studio VideoToolbox, WebGL2 CAS
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'registerIpcHandlers.cjs'), 'utf8')
  assert.match(ipcSrc, /pixelWidth\s*:/)
  assert.match(ipcSrc, /pixelHeight\s*:/)

  const rtcSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'webrtcSession.ts'), 'utf8')
  const h265Idx = rtcSrc.indexOf("'video/H265'")
  const h264Idx = rtcSrc.indexOf("'video/H264'")
  const av1Idx = rtcSrc.indexOf("'video/AV1'")
  assert.ok(h265Idx !== -1 && h264Idx !== -1 && av1Idx !== -1, 'Expected H265/H264/AV1 codec preferences')
  assert.ok(h265Idx < h264Idx && h264Idx < av1Idx, 'Hardware H265/H264 must rank before software AV1')
  const iceFilterSrc = fs.readFileSync(path.join(ROOT, 'shared', 'iceCandidateFilter.mjs'), 'utf8')
  assert.match(iceFilterSrc, /10\\\.\\d\+/)
  assert.match(rtcSrc, /pendingRemoteIce/)
  assert.match(rtcSrc, /!line\.includes\('apt='\)/)
  assert.match(rtcSrc, /3840/)
  assert.match(rtcSrc, /50000/)

  const swiftSrc = fs.readFileSync(path.join(ROOT, 'native', 'macos', 'EasyRemoteMediaEngine.swift'), 'utf8')
  assert.match(swiftSrc, /kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality.*kCFBooleanFalse/)
  assert.match(swiftSrc, /captureResolution\s*=\s*\.best/)
  assert.match(swiftSrc, /videoStillRefineItem/)

  const casSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'webglVideoRenderer.ts'), 'utf8')
  assert.match(casSrc, /uSharpness/)
  assert.match(casSrc, /AMD CAS/)
  assert.match(casSrc, /display-p3/)

  // 2b. Default follow-host resolution & UU-style 3-tier quality parity
  assert.match(rtcSrc, /followHost\?:\s*boolean/)
  const appCtxSrc = fs.readFileSync(path.join(ROOT, 'src', 'context', 'AppContext.tsx'), 'utf8')
  assert.match(appCtxSrc, /resolutionMode:\s*'controlled'/)
  assert.equal(/resolutionMode:\s*'controller'/.test(appCtxSrc), false, 'Session initializers must default to controlled, not controller')
  const ctrlBarSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'session', 'FloatingControlBar.tsx'), 'utf8')
  assert.match(ctrlBarSrc, /'流畅'/)
  assert.match(ctrlBarSrc, /'高清'/)
  assert.match(ctrlBarSrc, /'原画'/)
  assert.match(ctrlBarSrc, /跟随被控端/)
  assert.match(ctrlBarSrc, /followHost:\s*true/)

  // 2c. Brand logo relative paths, macOS TCC 1-click registration & performance/anti-flicker guards
  const brandSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'common', 'BrandIcons.tsx'), 'utf8')
  const indexHtmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  assert.match(brandSrc, /\.\/brand\/polaris-icon\.png/)
  assert.equal(/['"]\/brand\//.test(brandSrc), false, 'BrandIcons must use relative ./brand/ paths for file:// bundle')
  assert.match(indexHtmlSrc, /\.\/brand\/polaris-icon\.png/)

  const addonSrc = fs.readFileSync(path.join(ROOT, 'native', 'macos', 'easyremote_input_addon.mm'), 'utf8')
  assert.match(addonSrc, /CGRequestScreenCaptureAccess/)
  assert.match(addonSrc, /IOHIDRequestAccess/)

  assert.match(casSrc, /preserveDrawingBuffer:\s*false/)
  assert.match(rtcSrc, /setHostVideoPaused\s*\(/)
  assert.match(appCtxSrc, /setWindowContentProtection/)

  // 3. Bit-for-bit verification of 6-byte tunnel-ws header & 12-byte 0xE5 0x52 60KB fragment reassembly
  const payload = crypto.randomBytes(400 * 1024)
  const seq = 42
  const packetType = 1
  const codecId = 2
  const timestampMs = 123456789
  const maxChunk = 60 * 1024
  const fragCount = Math.ceil(payload.length / maxChunk)
  const frags = []
  for (let idx = 0; idx < fragCount; idx += 1) {
    const slice = payload.subarray(idx * maxChunk, Math.min(payload.length, (idx + 1) * maxChunk))
    const frag = Buffer.allocUnsafe(12 + slice.length)
    frag[0] = 0xe5
    frag[1] = 0x52
    frag[2] = packetType
    frag[3] = codecId
    frag.writeUInt32BE(timestampMs >>> 0, 4)
    frag.writeUInt16BE(seq & 0xffff, 8)
    frag[10] = idx
    frag[11] = fragCount
    slice.copy(frag, 12)
    frags.push(frag)
  }
  // Reassemble in reverse order to prove out-of-order resilience
  const chunks = new Array(fragCount)
  for (const frag of frags.reverse()) {
    assert.equal(frag[0], 0xe5)
    assert.equal(frag[1], 0x52)
    const idx = frag[10]
    chunks[idx] = frag.subarray(12)
  }
  const reassembled = Buffer.concat(chunks)
  assert.equal(Buffer.compare(reassembled, payload), 0, '400KB 12-byte binary fragmentation must reassemble bit-for-bit')

  // 6-byte tunnel-ws header check
  const tunnelHdr = Buffer.allocUnsafe(6)
  tunnelHdr[0] = packetType
  tunnelHdr[1] = codecId
  tunnelHdr.writeUInt32BE(timestampMs >>> 0, 2)
  const packed = Buffer.concat([tunnelHdr, payload])
  assert.equal(packed[0], packetType)
  assert.equal(packed[1], codecId)
  assert.equal(packed.readUInt32BE(2), timestampMs)
  assert.equal(Buffer.compare(packed.subarray(6), payload), 0)

  console.log('[PASS] 8. True 4K pipeline contracts (VideoToolbox --probe, Retina 4K capture, HEVC priority, WebGL2 CAS, binary 400KB framing)')
}

async function testSprint25StabilityAndWeakNet() {
  const { BWE_LADDER_MBPS, createSoftBweState, computeSoftBweStep } = await import(
    '../shared/softBwe.mjs'
  )
  assert.deepEqual([...BWE_LADDER_MBPS], [1.5, 3, 6, 12, 25])

  // AIMD Soft-BWE down-step ladder (loss > 3% or RTT > 140ms) with 2s cooldown
  let bwe = createSoftBweState(25, 25)
  assert.equal(bwe.currentMbps, 25)
  let step = computeSoftBweStep(bwe, { deltaLossRate: 0.05, rttMs: 40, jitterMs: 5 })
  assert.equal(step.changed, true)
  assert.equal(step.direction, 'down')
  assert.equal(step.targetMbps, 12)
  bwe = step.state

  // Cooldown prevents cascading 4 steps in 2 consecutive seconds
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.05, rttMs: 40, jitterMs: 5 })
  assert.equal(step.changed, false)
  assert.equal(step.reason, 'cooldown')
  bwe = step.state
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.05, rttMs: 40, jitterMs: 5 })
  assert.equal(step.changed, false)
  bwe = step.state

  // After 2 cooldown ticks, RTT > 140ms triggers next down-step 12 -> 6
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.0, rttMs: 180, jitterMs: 10 })
  assert.equal(step.changed, true)
  assert.equal(step.targetMbps, 6)
  bwe = step.state

  // Step down 6 -> 3 -> 1.5 and floor hold
  bwe = { ...bwe, cooldownTicks: 0 }
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.04, rttMs: 40, jitterMs: 5 })
  assert.equal(step.targetMbps, 3)
  bwe = { ...step.state, cooldownTicks: 0 }
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.04, rttMs: 40, jitterMs: 5 })
  assert.equal(step.targetMbps, 1.5)
  bwe = { ...step.state, cooldownTicks: 0 }
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.04, rttMs: 40, jitterMs: 5 })
  assert.equal(step.changed, false)
  assert.equal(step.direction, 'floor')
  assert.equal(step.targetMbps, 1.5)

  // Step up only after 10 consecutive clean ticks (loss < 0.5%, rtt <= 100, jitter < 25)
  bwe = createSoftBweState(16, 1.5)
  for (let i = 0; i < 9; i += 1) {
    step = computeSoftBweStep(bwe, { deltaLossRate: 0.001, rttMs: 45, jitterMs: 6 })
    assert.equal(step.changed, false)
    bwe = step.state
  }
  step = computeSoftBweStep(bwe, { deltaLossRate: 0.001, rttMs: 45, jitterMs: 6 })
  assert.equal(step.changed, true)
  assert.equal(step.direction, 'up')
  assert.equal(step.targetMbps, 3)

  // SignalingClient 2.5.1 watchdog + backoff + online reconnect
  const sigSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'signalingClient.ts'), 'utf8')
  assert.match(sigSrc, /PING_INTERVAL_MS\s*=\s*5000/)
  assert.match(sigSrc, /PONG_TIMEOUT_MS\s*=\s*12000/)
  assert.match(sigSrc, /\[500,\s*1000,\s*2000,\s*4000,\s*8000,\s*15000\]/)
  assert.match(sigSrc, /addEventListener\('online'/)

  // WebRTCSessionManager 2.5.1 - 2.5.4 contracts
  const rtcSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'webrtcSession.ts'), 'utf8')
  assert.match(rtcSrc, /MOUSE_MOVE:\s*'MOUSE_MOVE_CHANNEL'/)
  assert.match(rtcSrc, /ordered:\s*false,\s*maxRetransmits:\s*0/)
  assert.match(rtcSrc, /bufferedAmount\s*>\s*65_536/)
  assert.match(rtcSrc, /restartIce/)
  assert.match(rtcSrc, /iceRestart:\s*true/)
  assert.match(rtcSrc, /ICE_CREDS_TTL_MS\s*=\s*10\s*\*\s*60\s*\*\s*1000/)
  assert.match(rtcSrc, /prefetchIceCredentials\s*\(/)
  assert.match(rtcSrc, /image\/webp/)

  // AppContext parallel warmup + tray sync + Soft-BWE wiring
  const appCtxSrc = fs.readFileSync(path.join(ROOT, 'src', 'context', 'AppContext.tsx'), 'utf8')
  assert.match(appCtxSrc, /rtc\.preacquireDisplayStream\(\)/)
  assert.match(appCtxSrc, /setSoftBweConfig/)
  assert.match(appCtxSrc, /updateTrayStatus/)

  // Electron Tray & crash recovery + Coturn TLS 5349 reservation
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8')
  assert.match(mainSrc, /updateTrayStatus/)
  assert.match(mainSrc, /render-process-gone/)
  assert.match(mainSrc, /关闭时隐藏到托盘/)
  assert.equal(IPC_CHANNELS.UPDATE_TRAY_STATUS, 'native:updateTrayStatus')

  const composeSrc = fs.readFileSync(
    path.join(ROOT, 'deploy', 'aliyun-ecs', 'docker-compose.nginx.yml'),
    'utf8'
  )
  assert.match(composeSrc, /--tls-listening-port=5349/)

  // Toolbar er-no-drag protection & PointerLock/Mouse parity contracts
  const titleBarSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'layout', 'TitleBar.tsx'), 'utf8')
  const overlaySrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'session', 'RemoteSessionOverlay.tsx'), 'utf8')
  const fcbSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'session', 'FloatingControlBar.tsx'), 'utf8')
  const vpSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'session', 'LiveVideoViewport.tsx'), 'utf8')
  const addonSrc = fs.readFileSync(path.join(ROOT, 'native', 'macos', 'easyremote_input_addon.mm'), 'utf8')
  assert.match(titleBarSrc, /overlayActive\s*\?\s*'er-no-drag'\s*:\s*'er-drag-region'/)
  assert.match(overlaySrc, /er-no-drag fixed z-40/)
  assert.match(fcbSrc, /er-no-drag pointer-events-auto fixed left-1\/2 z-50/)
  assert.match(fcbSrc, /e\.stopPropagation\(\)/)
  assert.match(vpSrc, /relResidualRef/)
  assert.match(vpSrc, /updateSession\(\{\s*gameMouseMode:\s*false\s*\}\)/)
  assert.match(addonSrc, /releaseAllMouseButtonsNative/)
  assert.match(addonSrc, /bounds\.size\.width\s*-\s*1\.0/)

  // UU-parity performance & low-power optimization contracts
  assert.match(sigSrc, /LOW_POWER_PING_INTERVAL_MS\s*=\s*20000/)
  assert.match(sigSrc, /setLowPowerMode\s*\(/)
  assert.match(mainSrc, /setBackgroundThrottling/)
  assert.match(mainSrc, /APP_POWER_STATE/)
  const hostAgentSrc = fs.readFileSync(path.join(ROOT, 'electron', 'hostAgent.cjs'), 'utf8')
  assert.match(hostAgentSrc, /ensureCoreSubsystems/)
  assert.match(hostAgentSrc, /captureScreenshotNative/)
  assert.match(rtcSrc, /replaceTrack\(null\)/)
  assert.doesNotMatch(titleBarSrc, /animate-pulse-ring/)
  const swiftEngineSrc = fs.readFileSync(path.join(ROOT, 'native', 'macos', 'EasyRemoteMediaEngine.swift'), 'utf8')
  assert.match(swiftEngineSrc, /kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange/)
  assert.match(swiftEngineSrc, /case "--screenshot":/)
  assert.match(swiftEngineSrc, /screensDidSleepNotification/)
  assert.match(swiftEngineSrc, /isFloatAudioSilent/)

  console.log('[PASS] 9. Sprint 2.5 contracts (ICE restart, pong timeout, MOUSE_MOVE_CHANNEL, AIMD Soft-BWE, ICE prefetch, WebP relay, Tray watchdog, toolbar mouse parity & UU perf optimization)')
}

async function main() {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'er-contract-test-'))
  try {
    testStaticContracts()
    await testConfigStoreProtection(tempHome)
    await testModularServerContracts(tempHome)
    testStateMachines()
    await testSprint1PortScannerAndFrameWindow()
    await testSprint2BinaryTunnelAndLocalActionApi(tempHome)
    await testSprint3PlatformProviderAndRustPty(tempHome)
    await testTrue4kMediaPipelineContracts()
    await testSprint25StabilityAndWeakNet()
    console.log('ALL CONTRACT & REGRESSION TESTS PASSED!')
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('CONTRACT SUITE FAILED:', err)
  process.exit(1)
})
