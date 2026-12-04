import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'

function parseBoolEnv(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback
  const s = String(v).trim().toLowerCase()
  return s === '1' || s === 'true' || s === 'yes' || s === 'on'
}

function normalizePrefix(prefix) {
  const clean = String(prefix || '').trim().replace(/^\/+/, '')
  if (!clean) return ''
  return clean.endsWith('/') ? clean : `${clean}/`
}

function normalizeKey(key) {
  return String(key || '').trim().replace(/^\/+/, '')
}

function encodeOssKey(key) {
  return normalizeKey(key)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

/**
 * Resolves Aliyun OSS configuration from environment variables (`POLARIS_OSS_*` preferred, `OSS_*` fallback).
 */
export function resolveOssConfig(env = process.env, { preferPublic = false } = {}) {
  const bucket = String(env.POLARIS_OSS_BUCKET || env.OSS_BUCKET || '').trim()
  const region = String(env.POLARIS_OSS_REGION || env.OSS_REGION || '').trim()
  const endpointOverride = String(env.POLARIS_OSS_ENDPOINT || env.OSS_ENDPOINT || '').trim()
  const accessKeyId = String(env.POLARIS_OSS_ACCESS_KEY_ID || env.OSS_ACCESS_KEY_ID || '').trim()
  const accessKeySecret = String(env.POLARIS_OSS_ACCESS_KEY_SECRET || env.OSS_ACCESS_KEY_SECRET || '').trim()
  const internal = preferPublic
    ? false
    : parseBoolEnv(env.POLARIS_OSS_INTERNAL ?? env.OSS_INTERNAL, false)
  const publicBaseUrl = String(env.POLARIS_OSS_PUBLIC_BASE_URL || env.OSS_PUBLIC_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '')
  const backupPrefix = normalizePrefix(env.POLARIS_OSS_BACKUP_PREFIX || env.OSS_BACKUP_PREFIX || 'polaris/backups/')
  const releasePrefix = normalizePrefix(env.POLARIS_OSS_RELEASE_PREFIX || env.OSS_RELEASE_PREFIX || 'polaris/releases/')
  const objectAcl = String(env.POLARIS_OSS_OBJECT_ACL || env.OSS_OBJECT_ACL || '').trim()

  return {
    bucket,
    region,
    endpointOverride,
    internal,
    accessKeyId,
    accessKeySecret,
    publicBaseUrl,
    backupPrefix,
    releasePrefix,
    objectAcl,
    configured: Boolean(bucket && (region || endpointOverride) && accessKeyId && accessKeySecret),
  }
}

/**
 * Computes Aliyun OSS REST v1 HMAC-SHA1 Authorization header.
 */
export function signOssRequest({
  method,
  bucket,
  key = '',
  contentMd5 = '',
  contentType = '',
  date,
  ossHeaders = {},
  subresource = '',
  accessKeyId,
  accessKeySecret,
}) {
  if (!bucket || !accessKeyId || !accessKeySecret) {
    throw new Error('Missing bucket or Aliyun OSS credentials for signing')
  }
  const verb = String(method || 'GET').toUpperCase()
  const cleanKey = normalizeKey(key)
  const canonicalOssHeaders = Object.entries(ossHeaders || {})
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '')
    .map(([k, v]) => [String(k).toLowerCase().trim(), String(v).trim()])
    .filter(([k]) => k.startsWith('x-oss-'))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}:${v}\n`)
    .join('')

  const baseResource = cleanKey ? `/${bucket}/${cleanKey}` : `/${bucket}/`
  const canonicalResource = subresource ? `${baseResource}?${subresource}` : baseResource
  const stringToSign = `${verb}\n${contentMd5}\n${contentType}\n${date}\n${canonicalOssHeaders}${canonicalResource}`
  const signature = crypto
    .createHmac('sha1', accessKeySecret)
    .update(stringToSign, 'utf8')
    .digest('base64')

  return `OSS ${accessKeyId}:${signature}`
}

/**
 * Builds request URL target and Host header for either real Aliyun OSS or an override test/custom endpoint.
 */
export function buildOssRequestTarget(cfg, key = '', { query = '', forcePublic = false } = {}) {
  const cleanKey = normalizeKey(key)
  const encodedPath = `/${cleanKey ? encodeOssKey(cleanKey) : ''}`
  const pathWithQuery = query ? `${encodedPath}?${query}` : encodedPath

  if (cfg.endpointOverride) {
    const raw = /^https?:\/\//i.test(cfg.endpointOverride)
      ? cfg.endpointOverride
      : `https://${cfg.endpointOverride}`
    const parsed = new URL(raw)
    const isIpOrLocal = /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(parsed.hostname)
    const host = isIpOrLocal || parsed.hostname.startsWith(`${cfg.bucket}.`)
      ? parsed.host
      : `${cfg.bucket}.${parsed.host}`
    return {
      protocol: parsed.protocol,
      hostname: isIpOrLocal ? parsed.hostname : host.split(':')[0],
      port: parsed.port ? Number(parsed.port) : parsed.protocol === 'http:' ? 80 : 443,
      hostHeader: host,
      path: pathWithQuery,
      href: `${parsed.protocol}//${isIpOrLocal ? parsed.host : host}${pathWithQuery}`,
    }
  }

  if (!cfg.region) {
    throw new Error('OSS region or endpointOverride is required')
  }
  const regionHost = cfg.region.includes('.aliyuncs.com')
    ? cfg.region
    : `${cfg.region}${cfg.internal && !forcePublic ? '-internal' : ''}.aliyuncs.com`
  const host = `${cfg.bucket}.${regionHost}`
  return {
    protocol: 'https:',
    hostname: host,
    port: 443,
    hostHeader: host,
    path: pathWithQuery,
    href: `https://${host}${pathWithQuery}`,
  }
}

/**
 * Computes public HTTPS download URL for an uploaded release artifact.
 */
export function buildPublicObjectUrl(cfg, key) {
  const encoded = encodeOssKey(key)
  if (cfg.publicBaseUrl) {
    return `${cfg.publicBaseUrl}/${encoded}`
  }
  if (cfg.endpointOverride && /^https?:\/\//i.test(cfg.endpointOverride)) {
    const target = buildOssRequestTarget(cfg, key, { forcePublic: true })
    return target.href
  }
  const regionHost = cfg.region.includes('.aliyuncs.com')
    ? cfg.region.replace('-internal.aliyuncs.com', '.aliyuncs.com')
    : `${cfg.region}.aliyuncs.com`
  return `https://${cfg.bucket}.${regionHost}/${encoded}`
}

function sendOssHttp({ target, method, headers, bodyStream, contentLength, timeoutMs = 120_000 }) {
  return new Promise((resolve, reject) => {
    const client = target.protocol === 'http:' ? http : https
    const reqHeaders = {
      Host: target.hostHeader,
      ...headers,
    }
    if (typeof contentLength === 'number') {
      reqHeaders['Content-Length'] = String(contentLength)
    }

    const req = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: target.path,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: text,
          })
        })
      }
    )

    req.on('timeout', () => {
      req.destroy(new Error(`OSS ${method} timed out after ${timeoutMs}ms`))
    })
    req.on('error', reject)

    if (bodyStream) {
      bodyStream.on('error', (err) => {
        req.destroy(err)
      })
      bodyStream.pipe(req)
    } else {
      req.end()
    }
  })
}

function formatOssError(op, key, res) {
  const codeMatch = res.body.match(/<Code>([^<]+)<\/Code>/)
  const msgMatch = res.body.match(/<Message>([^<]+)<\/Message>/)
  const detail = [codeMatch?.[1], msgMatch?.[1]].filter(Boolean).join(': ') || res.body.slice(0, 240)
  return new Error(`OSS ${op} (${key}) failed HTTP ${res.status}${detail ? ` - ${detail}` : ''}`)
}

/**
 * Streams a local file to Aliyun OSS via signed PUT Object.
 */
export async function putObjectFile(
  cfg,
  { key, filePath, contentType = 'application/octet-stream', cacheControl = '', contentDisposition = '', acl = '' }
) {
  if (!cfg?.configured) {
    throw new Error('Aliyun OSS configuration incomplete (requires bucket, region/endpoint, accessKeyId, accessKeySecret)')
  }
  const cleanKey = normalizeKey(key)
  const stat = fs.statSync(filePath)
  if (!stat.isFile()) {
    throw new Error(`Upload path is not a file: ${filePath}`)
  }

  const date = new Date().toUTCString()
  const effectiveAcl = acl || cfg.objectAcl || ''
  const ossHeaders = {}
  if (effectiveAcl) ossHeaders['x-oss-object-acl'] = effectiveAcl

  const auth = signOssRequest({
    method: 'PUT',
    bucket: cfg.bucket,
    key: cleanKey,
    contentType,
    date,
    ossHeaders,
    accessKeyId: cfg.accessKeyId,
    accessKeySecret: cfg.accessKeySecret,
  })

  const headers = {
    Date: date,
    'Content-Type': contentType,
    Authorization: auth,
    ...ossHeaders,
  }
  if (cacheControl) headers['Cache-Control'] = cacheControl
  if (contentDisposition) headers['Content-Disposition'] = contentDisposition

  const target = buildOssRequestTarget(cfg, cleanKey)
  const stream = fs.createReadStream(filePath)
  const res = await sendOssHttp({
    target,
    method: 'PUT',
    headers,
    bodyStream: stream,
    contentLength: stat.size,
    timeoutMs: 10 * 60 * 1000,
  })

  if (res.status < 200 || res.status >= 300) {
    throw formatOssError('PUT', cleanKey, res)
  }

  return {
    ok: true,
    key: cleanKey,
    bytes: stat.size,
    etag: String(res.headers.etag || '').replace(/"/g, ''),
    url: buildPublicObjectUrl(cfg, cleanKey),
  }
}

/**
 * Lists objects under a prefix using OSS v1 GetBucket (`GET /?prefix=...`) with marker pagination.
 */
export async function listObjects(cfg, { prefix = '', maxKeys = 1000 } = {}) {
  if (!cfg?.configured) {
    throw new Error('Aliyun OSS configuration incomplete')
  }
  const cleanPrefix = String(prefix || '').replace(/^\/+/, '')
  const items = []
  let marker = ''

  for (let page = 0; page < 50; page += 1) {
    const params = new URLSearchParams()
    if (cleanPrefix) params.set('prefix', cleanPrefix)
    params.set('max-keys', String(Math.min(1000, Math.max(1, Number(maxKeys) || 1000))))
    if (marker) params.set('marker', marker)

    const date = new Date().toUTCString()
    const auth = signOssRequest({
      method: 'GET',
      bucket: cfg.bucket,
      key: '',
      date,
      accessKeyId: cfg.accessKeyId,
      accessKeySecret: cfg.accessKeySecret,
    })

    const target = buildOssRequestTarget(cfg, '', { query: params.toString() })
    const res = await sendOssHttp({
      target,
      method: 'GET',
      headers: { Date: date, Authorization: auth },
      timeoutMs: 30_000,
    })
    if (res.status < 200 || res.status >= 300) {
      throw formatOssError('LIST', cleanPrefix || '/', res)
    }

    const contentRe = /<Contents>([\s\S]*?)<\/Contents>/g
    let match
    while ((match = contentRe.exec(res.body)) !== null) {
      const block = match[1]
      const keyMatch = block.match(/<Key>([^<]*)<\/Key>/)
      const modMatch = block.match(/<LastModified>([^<]*)<\/LastModified>/)
      const sizeMatch = block.match(/<Size>(\d+)<\/Size>/)
      if (keyMatch) {
        items.push({
          key: decodeXmlEntities(keyMatch[1]),
          lastModified: modMatch ? modMatch[1] : '',
          size: sizeMatch ? Number(sizeMatch[1]) : 0,
        })
      }
    }

    const truncMatch = res.body.match(/<IsTruncated>(true|false)<\/IsTruncated>/i)
    const nextMarkerMatch = res.body.match(/<NextMarker>([^<]*)<\/NextMarker>/)
    if (!truncMatch || truncMatch[1].toLowerCase() !== 'true') break
    marker = nextMarkerMatch ? decodeXmlEntities(nextMarkerMatch[1]) : items[items.length - 1]?.key || ''
    if (!marker) break
  }

  return items
}

/**
 * Deletes a single object from Aliyun OSS via signed DELETE Object.
 */
export async function deleteObject(cfg, key) {
  if (!cfg?.configured) {
    throw new Error('Aliyun OSS configuration incomplete')
  }
  const cleanKey = normalizeKey(key)
  const date = new Date().toUTCString()
  const auth = signOssRequest({
    method: 'DELETE',
    bucket: cfg.bucket,
    key: cleanKey,
    date,
    accessKeyId: cfg.accessKeyId,
    accessKeySecret: cfg.accessKeySecret,
  })

  const target = buildOssRequestTarget(cfg, cleanKey)
  const res = await sendOssHttp({
    target,
    method: 'DELETE',
    headers: { Date: date, Authorization: auth },
    timeoutMs: 30_000,
  })
  if (res.status < 200 || res.status >= 300) {
    throw formatOssError('DELETE', cleanKey, res)
  }
  return { ok: true, key: cleanKey }
}
