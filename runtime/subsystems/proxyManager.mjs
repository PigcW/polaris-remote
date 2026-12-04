import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Mirrors UURemote NetworkProxyManager + ControlledProxyManager:
 * detects OS proxy (`scutil --proxy` on macOS or env vars), tests proxy reachability,
 * and maps proxy settings to Electron session.setProxy() configuration.
 */
export async function detectSystemProxy() {
  const result = {
    enabled: false,
    httpEnabled: false,
    httpHost: '',
    httpPort: '',
    httpsEnabled: false,
    httpsHost: '',
    httpsPort: '',
    socksEnabled: false,
    socksHost: '',
    socksPort: '',
    exceptionsList: ['127.0.0.1', 'localhost', '*.local', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12'],
    source: process.platform === 'darwin' ? 'scutil' : 'env',
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2000 })
      const getVal = (key) => {
        const m = stdout.match(new RegExp(`${key}\\s*:\\s*([^\\n]+)`))
        return m ? m[1].trim() : ''
      }
      result.httpEnabled = getVal('HTTPEnable') === '1'
      result.httpHost = getVal('HTTPProxy')
      result.httpPort = getVal('HTTPPort')
      result.httpsEnabled = getVal('HTTPSEnable') === '1'
      result.httpsHost = getVal('HTTPSProxy')
      result.httpsPort = getVal('HTTPSPort')
      result.socksEnabled = getVal('SOCKSEnable') === '1'
      result.socksHost = getVal('SOCKSProxy')
      result.socksPort = getVal('SOCKSPort')
      result.enabled = Boolean(
        (result.httpEnabled && result.httpHost) ||
          (result.httpsEnabled && result.httpsHost) ||
          (result.socksEnabled && result.socksHost)
      )
      return result
    } catch {
      // fall through to env vars
    }
  }

  const envUrl = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  if (envUrl) {
    try {
      const u = new URL(envUrl)
      result.enabled = true
      result.httpEnabled = true
      result.httpHost = u.hostname
      result.httpPort = u.port || '8080'
      result.source = 'env'
    } catch {
      // ignore invalid env proxy
    }
  }
  return result
}

export function testProxy({ host, port, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim()
    const cleanPort = Number(port)
    if (!cleanHost || !Number.isFinite(cleanPort) || cleanPort <= 0 || cleanPort > 65535) {
      resolve({ ok: false, latencyMs: 0, message: '代理地址或端口无效' })
      return
    }

    const started = Date.now()
    const sock = net.createConnection({ host: cleanHost, port: cleanPort })
    let done = false
    const finish = (ok, message) => {
      if (done) return
      done = true
      sock.destroy()
      resolve({ ok, latencyMs: Math.max(1, Date.now() - started), message })
    }

    sock.setTimeout(timeoutMs, () => finish(false, `连接超时 (${timeoutMs} ms)`))
    sock.on('connect', () => finish(true, `TCP 握手成功 (${cleanHost}:${cleanPort})`))
    sock.on('error', (err) => finish(false, err?.message || '连接被拒绝'))
  })
}

export async function toElectronProxyConfig(settings = {}) {
  const mode = settings.proxyMode || 'none'
  if (mode === 'none') {
    return { mode: 'direct' }
  }
  const bypass = '<local>,127.0.0.1,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,*.local'
  if (mode === 'system') {
    const sys = await detectSystemProxy()
    if (!sys.enabled) return { mode: 'direct' }
    const rules = []
    if (sys.httpsEnabled && sys.httpsHost && sys.httpsPort) {
      rules.push(`https=${sys.httpsHost}:${sys.httpsPort}`)
    }
    if (sys.httpEnabled && sys.httpHost && sys.httpPort) {
      rules.push(`http=${sys.httpHost}:${sys.httpPort}`)
    }
    if (sys.socksEnabled && sys.socksHost && sys.socksPort) {
      rules.push(`socks=socks5://${sys.socksHost}:${sys.socksPort}`)
    }
    return rules.length > 0
      ? { mode: 'fixed_servers', proxyRules: rules.join(';'), proxyBypassRules: bypass }
      : { mode: 'system' }
  }

  const host = String(settings.proxyHost || '').trim()
  const port = String(settings.proxyPort || '').trim()
  if (!host || !port) return { mode: 'direct' }
  return {
    mode: 'fixed_servers',
    proxyRules: `http=${host}:${port};https=${host}:${port};socks=socks5://${host}:${port}`,
    proxyBypassRules: bypass,
  }
}
