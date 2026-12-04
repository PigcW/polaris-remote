/**
 * Zero-Base64 binary media transport over `/api/v1/tunnel-ws` and WebRTC BINARY_DATA_CHANNEL fragmentation.
 */

export interface NativeMediaPacket {
  streamId?: string
  packetType: number
  codecId: number
  timestampMs: number
  bytes?: Uint8Array
  base64?: string
  framesSent?: number
  status?: Record<string, any>
}

export const BINARY_MEDIA_MAGIC_0 = 0xe5
export const BINARY_MEDIA_MAGIC_1 = 0x52
export const BINARY_MEDIA_FRAG_HEADER_BYTES = 12
export const BINARY_MEDIA_FRAG_CHUNK_BYTES = 60 * 1024

export function unpackTunnelMediaFrame(buffer: ArrayBuffer | Uint8Array): NativeMediaPacket | null {
  const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (view.byteLength < 6) return null
  const dv = new DataView(view.buffer, view.byteOffset, view.byteLength)
  const packetType = view[0]
  const codecId = view[1]
  const timestampMs = dv.getUint32(2, false)
  const bytes = view.subarray(6)
  return {
    packetType,
    codecId,
    timestampMs,
    bytes,
  }
}

export function splitWebRtcBinaryFragments(
  packetType: number,
  codecId: number,
  timestampMs: number,
  bytes: Uint8Array,
  frameSeq: number
): Uint8Array[] {
  const totalLen = bytes.byteLength
  const fragTotal = Math.max(1, Math.min(255, Math.ceil(totalLen / BINARY_MEDIA_FRAG_CHUNK_BYTES) || 1))
  const out: Uint8Array[] = []
  const seq16 = frameSeq & 0xffff
  for (let i = 0; i < fragTotal; i++) {
    const start = i * BINARY_MEDIA_FRAG_CHUNK_BYTES
    const end = Math.min(totalLen, start + BINARY_MEDIA_FRAG_CHUNK_BYTES)
    const slice = bytes.subarray(start, end)
    const chunk = new Uint8Array(BINARY_MEDIA_FRAG_HEADER_BYTES + slice.byteLength)
    const dv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    chunk[0] = BINARY_MEDIA_MAGIC_0
    chunk[1] = BINARY_MEDIA_MAGIC_1
    chunk[2] = packetType & 0xff
    chunk[3] = codecId & 0xff
    chunk[4] = i & 0xff
    chunk[5] = fragTotal & 0xff
    dv.setUint16(6, seq16, false)
    dv.setUint32(8, timestampMs >>> 0, false)
    chunk.set(slice, BINARY_MEDIA_FRAG_HEADER_BYTES)
    out.push(chunk)
  }
  return out
}

export class WebRtcBinaryMediaReassembler {
  private pending = new Map<
    number,
    { packetType: number; codecId: number; timestampMs: number; total: number; parts: (Uint8Array | null)[]; received: number; ts: number }
  >()

  push(raw: ArrayBuffer | Uint8Array): NativeMediaPacket | null {
    const view = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    if (view.byteLength < BINARY_MEDIA_FRAG_HEADER_BYTES) return null
    if (view[0] !== BINARY_MEDIA_MAGIC_0 || view[1] !== BINARY_MEDIA_MAGIC_1) return null

    const dv = new DataView(view.buffer, view.byteOffset, view.byteLength)
    const packetType = view[2]
    const codecId = view[3]
    const fragIdx = view[4]
    const fragTotal = Math.max(1, view[5])
    const seq = dv.getUint16(6, false)
    const timestampMs = dv.getUint32(8, false)
    const body = view.subarray(BINARY_MEDIA_FRAG_HEADER_BYTES)

    if (fragTotal === 1 && fragIdx === 0) {
      return { packetType, codecId, timestampMs, bytes: body }
    }

    const now = Date.now()
    if (this.pending.size > 16) {
      for (const [k, v] of this.pending.entries()) {
        if (now - v.ts > 2000) this.pending.delete(k)
      }
    }

    let entry = this.pending.get(seq)
    if (!entry || entry.total !== fragTotal) {
      entry = {
        packetType,
        codecId,
        timestampMs,
        total: fragTotal,
        parts: new Array(fragTotal).fill(null),
        received: 0,
        ts: now,
      }
      this.pending.set(seq, entry)
    }

    if (fragIdx < fragTotal && entry.parts[fragIdx] === null) {
      entry.parts[fragIdx] = body
      entry.received += 1
    }

    if (entry.received < entry.total) return null
    this.pending.delete(seq)

    let totalBytes = 0
    for (const p of entry.parts) {
      if (!p) return null
      totalBytes += p.byteLength
    }
    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const p of entry.parts) {
      merged.set(p!, offset)
      offset += p!.byteLength
    }
    return {
      packetType: entry.packetType,
      codecId: entry.codecId,
      timestampMs: entry.timestampMs,
      bytes: merged,
    }
  }

  clear() {
    this.pending.clear()
  }
}

export class NativeMediaTransportClient {
  private ws: WebSocket | null = null
  private closed = false

  connect(
    url: string,
    onPacket: (pkt: NativeMediaPacket) => void,
    onStateChange?: (connected: boolean) => void
  ) {
    this.close()
    if (!url) return
    this.closed = false
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    this.ws = ws

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return
      onStateChange?.(true)
    }

    ws.onmessage = (ev) => {
      if (this.closed || this.ws !== ws) return
      if (!(ev.data instanceof ArrayBuffer)) return
      const pkt = unpackTunnelMediaFrame(ev.data)
      if (pkt) onPacket(pkt)
    }

    ws.onerror = () => {
      if (this.ws === ws) onStateChange?.(false)
    }

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null
        onStateChange?.(false)
      }
    }
  }

  isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN)
  }

  close() {
    this.closed = true
    if (this.ws) {
      try {
        this.ws.close(1000, 'controller_closed')
      } catch {
        // ignore close error
      }
      this.ws = null
    }
  }
}
