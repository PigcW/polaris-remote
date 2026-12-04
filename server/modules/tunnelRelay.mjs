const TUNNEL_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/
const MAX_TUNNEL_EARLY_BUFFER = 2 * 1024 * 1024

/**
 * Manages binary WebSocket TCP tunnel pairing (/api/v1/tunnel-ws) with zero welcome frames.
 */
export function createTunnelRelay({ relayStats }) {
  const tunnelPairs = new Map()

  function handleTunnelConnection(ws, reqUrl, isAuthorized) {
    if (!isAuthorized) {
      ws.close(4001, 'Unauthorized')
      return
    }
    const tunnelId = reqUrl.searchParams.get('tunnelId') || ''
    const role = reqUrl.searchParams.get('role') || ''
    if (!TUNNEL_ID_RE.test(tunnelId) || (role !== 'controller' && role !== 'host')) {
      ws.close(4000, 'Invalid tunnel params')
      return
    }

    const otherRole = role === 'controller' ? 'host' : 'controller'
    let pair = tunnelPairs.get(tunnelId)
    if (!pair) {
      pair = {
        controller: null,
        host: null,
        pendingToController: [],
        pendingToHost: [],
        pendingBytesController: 0,
        pendingBytesHost: 0,
        timer: null,
      }
      tunnelPairs.set(tunnelId, pair)
    }

    if (pair[role] && pair[role] !== ws) {
      try {
        pair[role].close(4009, 'Duplicate tunnel role')
      } catch {
        // ignore close error
      }
    }
    pair[role] = ws

    const flushKey = role === 'controller' ? 'pendingToController' : 'pendingToHost'
    const flushBytesKey = role === 'controller' ? 'pendingBytesController' : 'pendingBytesHost'
    if (pair[flushKey].length > 0) {
      for (const chunk of pair[flushKey]) {
        if (ws.readyState === ws.OPEN) {
          ws.send(chunk, { binary: true })
          relayStats.bytesForwarded += chunk.length
        }
      }
      pair[flushKey] = []
      pair[flushBytesKey] = 0
    }

    if (pair[otherRole] && pair[otherRole].readyState === ws.OPEN) {
      if (pair.timer) {
        clearTimeout(pair.timer)
        pair.timer = null
      }
    } else if (!pair.timer) {
      pair.timer = setTimeout(() => {
        const cur = tunnelPairs.get(tunnelId)
        if (cur && (!cur.controller || !cur.host)) {
          tunnelPairs.delete(tunnelId)
          try {
            cur.controller?.close(4008, 'Tunnel peer handshake timeout')
          } catch {}
          try {
            cur.host?.close(4008, 'Tunnel peer handshake timeout')
          } catch {}
        }
      }, 15000)
    }

    ws.on('message', (raw) => {
      const cur = tunnelPairs.get(tunnelId)
      if (!cur) return
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      const targetWs = cur[otherRole]
      if (targetWs && targetWs.readyState === ws.OPEN) {
        targetWs.send(buf, { binary: true })
        relayStats.bytesForwarded += buf.length
        return
      }
      const qKey = otherRole === 'controller' ? 'pendingToController' : 'pendingToHost'
      const bKey = otherRole === 'controller' ? 'pendingBytesController' : 'pendingBytesHost'
      if (cur[bKey] + buf.length > MAX_TUNNEL_EARLY_BUFFER) {
        ws.close(4008, 'Tunnel early buffer exceeded')
        return
      }
      cur[qKey].push(buf)
      cur[bKey] += buf.length
    })

    const cleanupTunnel = () => {
      const cur = tunnelPairs.get(tunnelId)
      if (!cur || cur[role] !== ws) return
      if (cur.timer) {
        clearTimeout(cur.timer)
        cur.timer = null
      }
      tunnelPairs.delete(tunnelId)
      const peerWs = cur[otherRole]
      if (peerWs && (peerWs.readyState === ws.OPEN || peerWs.readyState === ws.CONNECTING)) {
        try {
          peerWs.close(1000, 'Peer closed')
        } catch {
          // ignore close error
        }
      }
    }

    ws.on('close', cleanupTunnel)
    ws.on('error', cleanupTunnel)
  }

  return {
    tunnelPairs,
    handleTunnelConnection,
  }
}
