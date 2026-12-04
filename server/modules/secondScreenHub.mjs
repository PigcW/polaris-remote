import crypto from 'node:crypto'
import fs from 'node:fs'
import { API_PATHS, WS_TYPES } from '../../shared/protocol.mjs'

/**
 * Manages Wireless Second Screen PWA delivery, HTTP session lifecycle, paced binary frames, and RTC signaling.
 */
export function createSecondScreenHub({
  secondScreenHtmlPath,
  authToken = '',
  port,
  getLanIps,
  peersByClientId,
  relayStats,
  sendJson,
  sendHttpJson,
  readBodyJson,
}) {
  const secondScreenSessions = new Map()

  function sendBinaryFramePaced(rWs, raw) {
    if (!rWs || rWs.readyState !== rWs.OPEN || rWs.__erRtcActive) return
    const now = Date.now()
    const canSend =
      (!rWs.__erInFlight || now - (rWs.__erLastSendTs || 0) > 160) &&
      rWs.bufferedAmount < 64 * 1024
    if (canSend) {
      rWs.__erInFlight = 1
      rWs.__erLastSendTs = now
      rWs.__erPendingBin = null
      rWs.send(raw, { binary: true })
      relayStats.framesForwarded += 1
      relayStats.bytesForwarded += raw.length
    } else {
      rWs.__erPendingBin = raw
    }
  }

  async function handlePublicHttpRoutes(req, res, pathname, reqUrl) {
    if (pathname === API_PATHS.SECOND_SCREEN_HTML && req.method === 'GET') {
      try {
        const html = fs.readFileSync(secondScreenHtmlPath, 'utf8')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html)
      } catch {
        res.writeHead(500)
        res.end('Second screen receiver template missing')
      }
      return true
    }

    if (pathname === API_PATHS.SECOND_SCREEN_MANIFEST && req.method === 'GET') {
      const authQ = reqUrl.searchParams.get('auth') || ''
      const startUrl = authQ
        ? `${API_PATHS.SECOND_SCREEN_HTML}?auth=${encodeURIComponent(authQ)}`
        : API_PATHS.SECOND_SCREEN_HTML
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' })
      res.end(
        JSON.stringify({
          name: 'EasyRemote 无线副屏',
          short_name: 'EasyRemote 副屏',
          start_url: startUrl,
          scope: '/',
          display: 'standalone',
          orientation: 'any',
          background_color: '#050811',
          theme_color: '#050811',
        })
      )
      return true
    }

    return false
  }

  async function handleProtectedHttpRoutes(req, res, pathname, reqUrl) {
    if (pathname !== API_PATHS.SECOND_SCREEN_SESSION) return false
    if (req.method === 'POST') {
      const body = await readBodyJson(req)
      const token = body.token || `ss_${crypto.randomBytes(4).toString('hex')}`
      const lanIps = getLanIps()
      const entry = {
        token,
        hostClientId: String(body.hostClientId || ''),
        virtualDisplayId: Number(body.virtualDisplayId || 0),
        width: Number(body.width || 1920),
        height: Number(body.height || 1080),
        fps: Number(body.fps || 60),
        orientation: body.orientation || 'landscape',
        receivers: new Set(),
        receiverMap: new Map(),
        receiverScreen: null,
        lastFrame: null,
        lastBinaryFrame: null,
        hostStreamWs: null,
        lastError: null,
        framesReceived: 0,
        createdAt: Date.now(),
      }
      secondScreenSessions.set(token, entry)
      console.log(`[SecondScreen] created token=${token} displayId=${entry.virtualDisplayId} ${entry.width}x${entry.height}@${entry.fps}`)
      const primaryLanIp = lanIps[0] || '127.0.0.1'
      const authQ = authToken ? `&auth=${encodeURIComponent(authToken)}` : ''
      sendHttpJson(res, 200, {
        ok: true,
        session: {
          token,
          hostClientId: entry.hostClientId,
          virtualDisplayId: entry.virtualDisplayId,
          width: entry.width,
          height: entry.height,
          fps: entry.fps,
          lanUrl: `http://${primaryLanIp}:${port}${API_PATHS.SECOND_SCREEN_HTML}?token=${token}${authQ}`,
        },
      })
      return true
    }
    if (req.method === 'DELETE') {
      const token = reqUrl.searchParams.get('token') || ''
      const sess = secondScreenSessions.get(token)
      if (sess) {
        for (const rWs of sess.receivers) {
          sendJson(rWs, { type: WS_TYPES.SECOND_SCREEN_CLOSED, token })
        }
        secondScreenSessions.delete(token)
      }
      sendHttpJson(res, 200, { ok: true })
      return true
    }
    return false
  }

  function attachHostStream(ssTok) {
    const sess = ssTok ? secondScreenSessions.get(ssTok) : null
    return sess || null
  }

  function handleBinaryMessage(ws, raw, state) {
    if (state.attachedSecondScreenToken) {
      if (raw.length === 1 && raw[0] === 0xac) {
        ws.__erInFlight = 0
        if (ws.__erPendingBin && !ws.__erRtcActive) {
          const next = ws.__erPendingBin
          ws.__erPendingBin = null
          sendBinaryFramePaced(ws, next)
        }
      }
      return true
    }
    if (state.attachedHostSecondScreenToken) {
      const sess = secondScreenSessions.get(state.attachedHostSecondScreenToken)
      if (!sess) return true
      sess.lastError = null
      sess.lastBinaryFrame = raw
      if (!sess.framesReceived) {
        console.log(
          `[SecondScreen] first binary frame token=${sess.token} bytes=${raw.length} receivers=${sess.receivers.size}`
        )
      }
      sess.framesReceived = (sess.framesReceived || 0) + 1
      if (sess.receivers.size === 0) return true
      for (const rWs of sess.receivers) {
        sendBinaryFramePaced(rWs, raw)
      }
      return true
    }
    return false
  }

  function handleWsMessage(ws, msg, state, remoteIp) {
    if (msg.type === WS_TYPES.SECOND_SCREEN_JOIN) {
      let sess = msg.token ? secondScreenSessions.get(msg.token) : null
      if (!sess && secondScreenSessions.size > 0) {
        sess =
          Array.from(secondScreenSessions.values()).sort(
            (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
          )[0] || null
      }
      if (!sess) {
        sendJson(ws, { type: WS_TYPES.SECOND_SCREEN_JOINED, ok: false, waiting: true })
        return true
      }
      state.attachedSecondScreenToken = sess.token
      sess.receivers.add(ws)
      if (state.wsReceiverId) sess.receiverMap?.set(state.wsReceiverId, ws)
      ws.__erInFlight = 0
      ws.__erPendingBin = null
      ws.__erRtcActive = false
      if (msg.screen && typeof msg.screen === 'object') {
        sess.receiverScreen = msg.screen
      }
      sendJson(ws, {
        type: WS_TYPES.SECOND_SCREEN_JOINED,
        ok: true,
        receiverId: state.wsReceiverId,
        session: {
          token: sess.token,
          width: sess.width,
          height: sess.height,
          fps: sess.fps,
          orientation: sess.orientation,
        },
      })
      const scr = msg.screen || sess.receiverScreen || {}
      console.log(
        `[SecondScreen] client joined token=${sess.token} device=${scr.deviceLabel || 'unknown'} css=${scr.cssWidth || 0}x${scr.cssHeight || 0} phys=${scr.physWidth || 0}x${scr.physHeight || 0} dpr=${scr.dpr || 1} hasCachedFrame=${Boolean(sess.lastBinaryFrame || sess.lastFrame)}`
      )
      if (sess.lastBinaryFrame) {
        sendBinaryFramePaced(ws, sess.lastBinaryFrame)
      } else if (sess.lastFrame) {
        sendJson(ws, JSON.parse(sess.lastFrame))
      } else if (sess.lastError) {
        sendJson(ws, { type: WS_TYPES.SECOND_SCREEN_ERROR, token: sess.token, message: sess.lastError })
      }
      const hostPeer = peersByClientId.get(sess.hostClientId)
      if (hostPeer) {
        sendJson(hostPeer.ws, {
          type: WS_TYPES.SECOND_SCREEN_CLIENT_JOINED,
          token: sess.token,
          receiverId: state.wsReceiverId,
          receiverIp: remoteIp,
          screen: msg.screen || null,
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_RESIZE && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      if (msg.screen && typeof msg.screen === 'object') {
        sess.receiverScreen = msg.screen
      }
      const scr = msg.screen || {}
      console.log(
        `[SecondScreen] client resized token=${sess.token} css=${scr.cssWidth || 0}x${scr.cssHeight || 0} phys=${scr.physWidth || 0}x${scr.physHeight || 0} dpr=${scr.dpr || 1} orientation=${scr.orientation || ''} scaleMode=${scr.scaleMode || ''}`
      )
      const hostPeer = peersByClientId.get(sess.hostClientId)
      if (hostPeer) {
        sendJson(hostPeer.ws, {
          type: WS_TYPES.SECOND_SCREEN_RESIZE,
          token: sess.token,
          screen: msg.screen || null,
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_REQUEST_KEYFRAME && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      if (sess.lastBinaryFrame) {
        sendBinaryFramePaced(ws, sess.lastBinaryFrame)
      } else if (sess.lastFrame) {
        sendJson(ws, JSON.parse(sess.lastFrame))
      } else if (sess.lastError) {
        sendJson(ws, { type: WS_TYPES.SECOND_SCREEN_ERROR, token: sess.token, message: sess.lastError })
      }
      if (sess.hostStreamWs && sess.hostStreamWs.readyState === sess.hostStreamWs.OPEN) {
        sendJson(sess.hostStreamWs, { type: WS_TYPES.SECOND_SCREEN_REQUEST_KEYFRAME, token: sess.token })
      }
      const hostPeer = peersByClientId.get(sess.hostClientId)
      if (hostPeer) {
        sendJson(hostPeer.ws, {
          type: WS_TYPES.SECOND_SCREEN_REQUEST_KEYFRAME,
          token: sess.token,
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_RECONFIGURED && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      if (typeof msg.virtualDisplayId === 'number') sess.virtualDisplayId = msg.virtualDisplayId
      if (Number(msg.width) > 0) sess.width = Number(msg.width)
      if (Number(msg.height) > 0) sess.height = Number(msg.height)
      if (Number(msg.fps) > 0) sess.fps = Number(msg.fps)
      if (typeof msg.orientation === 'string') sess.orientation = msg.orientation
      sess.lastFrame = null
      sess.lastBinaryFrame = null
      sess.lastError = null
      console.log(
        `[SecondScreen] reconfigured token=${sess.token} displayId=${sess.virtualDisplayId} ${sess.width}x${sess.height}@${sess.fps} (${sess.orientation})`
      )
      for (const rWs of sess.receivers) {
        sendJson(rWs, {
          type: WS_TYPES.SECOND_SCREEN_RECONFIGURED,
          token: sess.token,
          session: {
            token: sess.token,
            width: sess.width,
            height: sess.height,
            fps: sess.fps,
            orientation: sess.orientation,
          },
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_TOAST && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      for (const rWs of sess.receivers) {
        sendJson(rWs, {
          type: WS_TYPES.SECOND_SCREEN_TOAST,
          token: sess.token,
          level: msg.level || 'info',
          message: String(msg.message || ''),
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_ERROR && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      sess.lastError = String(msg.message || '宿主机屏幕采集失败')
      console.log(`[SecondScreen] error token=${sess.token} msg=${sess.lastError}`)
      for (const rWs of sess.receivers) {
        sendJson(rWs, {
          type: WS_TYPES.SECOND_SCREEN_ERROR,
          token: sess.token,
          message: sess.lastError,
        })
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_FRAME && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      sess.lastError = null
      const serialized = JSON.stringify(msg)
      if (!sess.framesReceived) {
        console.log(
          `[SecondScreen] first frame received token=${sess.token} bytes=${serialized.length} receivers=${sess.receivers.size}`
        )
      }
      sess.framesReceived = (sess.framesReceived || 0) + 1
      if (msg.packetType === 3 || msg.packetType === 1 || msg.dataUrl) {
        sess.lastFrame = serialized
      }
      if (sess.receivers.size === 0) return true
      for (const rWs of sess.receivers) {
        if (rWs.readyState === rWs.OPEN && rWs.bufferedAmount < 256 * 1024) {
          rWs.send(serialized)
        }
      }
      relayStats.framesForwarded += 1
      relayStats.bytesForwarded += serialized.length
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_RTC_ACTIVE && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      ws.__erRtcActive = Boolean(msg.active)
      if (!ws.__erRtcActive) {
        ws.__erInFlight = 0
        ws.__erPendingBin = null
        const hostPeer = peersByClientId.get(sess.hostClientId)
        if (hostPeer) {
          sendJson(hostPeer.ws, {
            type: WS_TYPES.SECOND_SCREEN_REQUEST_KEYFRAME,
            token: sess.token,
          })
        }
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_RTC && msg.token && msg.signal) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      if (state.attachedSecondScreenToken) {
        const hostPeer = peersByClientId.get(sess.hostClientId)
        if (hostPeer) {
          sendJson(hostPeer.ws, {
            type: WS_TYPES.SECOND_SCREEN_RTC,
            token: sess.token,
            receiverId: state.wsReceiverId,
            signal: msg.signal,
          })
        }
      } else {
        const target =
          (msg.receiverId && sess.receiverMap?.get(msg.receiverId)) ||
          Array.from(sess.receivers)[0]
        if (target) {
          sendJson(target, {
            type: WS_TYPES.SECOND_SCREEN_RTC,
            token: sess.token,
            signal: msg.signal,
          })
        }
      }
      return true
    }

    if (msg.type === WS_TYPES.SECOND_SCREEN_INPUT && msg.token) {
      const sess = secondScreenSessions.get(msg.token)
      if (!sess) return true
      const forwarded = {
        type: WS_TYPES.SECOND_SCREEN_INPUT,
        token: sess.token,
        virtualDisplayId: sess.virtualDisplayId,
        payload: msg.payload,
      }
      if (sess.hostStreamWs && sess.hostStreamWs.readyState === sess.hostStreamWs.OPEN) {
        sendJson(sess.hostStreamWs, forwarded)
      } else {
        const hostPeer = peersByClientId.get(sess.hostClientId)
        if (hostPeer) sendJson(hostPeer.ws, forwarded)
      }
      return true
    }

    return false
  }

  function cleanupSocket(ws, state, currentClientId) {
    if (state.attachedHostSecondScreenToken) {
      const sess = secondScreenSessions.get(state.attachedHostSecondScreenToken)
      if (sess && sess.hostStreamWs === ws) {
        sess.hostStreamWs = null
      }
    }
    if (state.attachedSecondScreenToken) {
      const sess = secondScreenSessions.get(state.attachedSecondScreenToken)
      if (sess) {
        sess.receivers.delete(ws)
        if (state.wsReceiverId) sess.receiverMap?.delete(state.wsReceiverId)
        const hostPeer = peersByClientId.get(sess.hostClientId)
        if (hostPeer) {
          sendJson(hostPeer.ws, {
            type: 'second_screen:client_left',
            token: sess.token,
            receiverId: state.wsReceiverId,
            remainingReceivers: sess.receivers.size,
          })
        }
      }
    }
    if (currentClientId) {
      for (const [tok, sess] of secondScreenSessions.entries()) {
        if (sess.hostClientId === currentClientId) {
          for (const rWs of sess.receivers) {
            sendJson(rWs, { type: WS_TYPES.SECOND_SCREEN_CLOSED, token: tok })
          }
          secondScreenSessions.delete(tok)
        }
      }
    }
  }

  return {
    secondScreenSessions,
    attachHostStream,
    handlePublicHttpRoutes,
    handleProtectedHttpRoutes,
    handleBinaryMessage,
    handleWsMessage,
    cleanupSocket,
  }
}
