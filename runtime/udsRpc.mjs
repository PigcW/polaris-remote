import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

/**
 * Lightweight Unix Domain Socket (or named pipe on Windows) JSON-line RPC server & client,
 * replicating XPCService / MachServices architecture with socket-level permission isolation.
 */
export function resolveSocketPath(name) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${name}`
  }
  return path.join(process.env.TMPDIR || '/tmp', `${name}.sock`)
}

export class UdsRpcServer {
  constructor(socketPath, handlers = {}) {
    this.socketPath = socketPath
    this.handlers = handlers
    this.server = null
    this.clients = new Set()
    this.active = false
  }

  async isAnotherInstanceAlive() {
    if (process.platform !== 'win32' && !fs.existsSync(this.socketPath)) {
      return false
    }
    return new Promise((resolve) => {
      const sock = net.createConnection(this.socketPath, () => {
        sock.destroy()
        resolve(true)
      })
      sock.setTimeout(350, () => {
        sock.destroy()
        resolve(false)
      })
      sock.on('error', () => resolve(false))
    })
  }

  async start({ skipIfAlive = true } = {}) {
    if (skipIfAlive && (await this.isAnotherInstanceAlive())) {
      this.active = false
      return { started: false, externalAlive: true, socketPath: this.socketPath }
    }
    if (process.platform !== 'win32' && fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore stale unlink errors
      }
    }

    return new Promise((resolve, reject) => {
      const srv = net.createServer((socket) => {
        this.clients.add(socket)
        let buf = ''
        socket.on('data', async (chunk) => {
          buf += chunk.toString('utf8')
          let idx
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim()
            buf = buf.slice(idx + 1)
            if (!line) continue
            let req
            try {
              req = JSON.parse(line)
            } catch {
              continue
            }
            const id = req.id
            const fn = this.handlers[req.method]
            if (!fn) {
              socket.write(JSON.stringify({ id, ok: false, error: `Unknown method: ${req.method}` }) + '\n')
              continue
            }
            try {
              const data = await fn(req.params || {})
              socket.write(JSON.stringify({ id, ok: true, data }) + '\n')
            } catch (err) {
              socket.write(JSON.stringify({ id, ok: false, error: err?.message || String(err) }) + '\n')
            }
          }
        })
        socket.on('close', () => this.clients.delete(socket))
        socket.on('error', () => {
          this.clients.delete(socket)
          socket.destroy()
        })
      })

      srv.on('error', (err) => reject(err))
      srv.listen(this.socketPath, () => {
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.socketPath, 0o600)
          } catch {
            // ignore chmod issues
          }
        }
        this.server = srv
        this.active = true
        resolve({ started: true, externalAlive: false, socketPath: this.socketPath })
      })
    })
  }

  stop() {
    for (const c of this.clients) c.destroy()
    this.clients.clear()
    if (this.server) {
      this.server.close()
      this.server = null
    }
    this.active = false
    if (process.platform !== 'win32' && fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath)
      } catch {
        // ignore
      }
    }
  }
}

export function callUdsRpc(socketPath, method, params = {}, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const id = `uds_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const sock = net.createConnection(socketPath)
    let buf = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(new Error(`IPC timeout (${method}) on ${socketPath}`))
    }, timeoutMs)

    sock.on('connect', () => {
      sock.write(JSON.stringify({ id, method, params }) + '\n')
    })

    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const idx = buf.indexOf('\n')
      if (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        clearTimeout(timer)
        settled = true
        sock.end()
        try {
          const resp = JSON.parse(line)
          if (resp.ok) resolve(resp.data)
          else reject(new Error(resp.error || 'IPC error'))
        } catch (err) {
          reject(err)
        }
      }
    })

    sock.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}
