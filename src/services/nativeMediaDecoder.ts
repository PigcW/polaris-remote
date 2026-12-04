/**
 * Hardware-accelerated WebCodecs H.264/HEVC VideoDecoder + WebGL2 CAS Renderer
 * + WebAudio 48kHz Int16 PCM player consuming zero-Base64 binary or base64 fallback packets.
 */
import { VideoRendererKind, WebGLVideoRenderer } from './webglVideoRenderer'

export interface MediaPacketPayload {
  packetType: number // 1=key, 2=delta, 3=jpeg, 4=audio_pcm_i16
  codecId: number // 1=h264, 2=hevc, 3=jpeg, 4=pcm, 5=hevc_hdr10, 6=hevc_444
  timestampMs: number
  base64?: string
  bytes?: Uint8Array
}

export interface DecodedFrameMeta {
  rendererKind: VideoRendererKind
  displayP3: boolean
  codecId: number
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export class NativeMediaDecoder {
  private decoder: VideoDecoder | null = null
  private currentCodec = ''
  private waitingForKey = true
  private canvas: HTMLCanvasElement | null = null
  private renderer = new WebGLVideoRenderer()
  private onFrameInfo?: (w: number, h: number, approxBytes: number, meta?: DecodedFrameMeta) => void
  private lastChunkBytes = 0
  private activeCodecId = 1

  constructor(onFrameInfo?: (w: number, h: number, approxBytes: number, meta?: DecodedFrameMeta) => void) {
    this.onFrameInfo = onFrameInfo
  }

  attachCanvas(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas
    this.renderer.attachCanvas(canvas)
  }

  setSharpness(level01: number) {
    this.renderer.setSharpness(level01)
  }

  getRendererKind(): VideoRendererKind {
    return this.renderer.getRendererKind()
  }

  isDisplayP3(): boolean {
    return this.renderer.isDisplayP3()
  }

  prepareCanvasForCapture(): boolean {
    return this.renderer.redrawLastFrame()
  }

  private ensureDecoder(codecId: number): VideoDecoder | null {
    if (typeof VideoDecoder === 'undefined') return null
    const isHevc = codecId === 2 || codecId === 5 || codecId === 6
    const codecStr =
      codecId === 5
        ? 'hvc1.2.4.L120.90' // HEVC Main10 HDR10
        : codecId === 6
          ? 'hvc1.4.10.L120.90' // HEVC RExt 4:4:4
          : codecId === 2
            ? 'hvc1.1.6.L120.90'
            : 'avc1.640033'
    if (this.decoder && this.currentCodec === codecStr && this.decoder.state === 'configured') {
      return this.decoder
    }
    this.closeDecoderOnly()
    this.currentCodec = codecStr
    this.waitingForKey = true
    this.decoder = new VideoDecoder({
      output: (frame) => {
        if (this.canvas) {
          this.renderer.renderFrame(frame, frame.displayWidth, frame.displayHeight)
          this.onFrameInfo?.(frame.displayWidth, frame.displayHeight, this.lastChunkBytes, {
            rendererKind: this.renderer.getRendererKind(),
            displayP3: this.renderer.isDisplayP3(),
            codecId: this.activeCodecId,
          })
          this.lastChunkBytes = 0
        }
        frame.close()
      },
      error: () => {
        this.waitingForKey = true
        this.closeDecoderOnly()
      },
    })
    const cfg: any = isHevc
      ? {
          codec: codecStr,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
          hevc: { format: 'annexb' },
        }
      : {
          codec: codecStr,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
          avc: { format: 'annexb' },
        }
    try {
      this.decoder.configure(cfg)
    } catch {
      try {
        this.decoder.configure({
          codec: isHevc ? 'hvc1.1.6.L120.90' : 'avc1.42E01F',
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
          ...(isHevc ? { hevc: { format: 'annexb' } } : { avc: { format: 'annexb' } }),
        } as any)
      } catch {
        this.decoder.configure({
          codec: isHevc ? 'hev1.1.6.L120.90' : 'avc1.42E01F',
          optimizeForLatency: true,
          ...(isHevc ? { hevc: { format: 'annexb' } } : { avc: { format: 'annexb' } }),
        } as any)
      }
    }
    return this.decoder
  }

  decodeVideoPacket(pkt: MediaPacketPayload) {
    if (pkt.packetType === 3 || pkt.codecId === 3) {
      if (!this.canvas) return
      let srcUrl = ''
      let approxLen = 0
      let revokeBlob = false
      if (pkt.bytes && pkt.bytes.byteLength > 0) {
        approxLen = pkt.bytes.byteLength
        const copy = new Uint8Array(pkt.bytes.byteLength)
        copy.set(pkt.bytes)
        srcUrl = URL.createObjectURL(new Blob([copy], { type: 'image/jpeg' }))
        revokeBlob = true
      } else if (pkt.base64) {
        approxLen = Math.round((pkt.base64.length * 3) / 4)
        srcUrl = pkt.base64.startsWith('data:') ? pkt.base64 : `data:image/jpeg;base64,${pkt.base64}`
      } else {
        return
      }
      const img = new Image()
      img.onload = () => {
        if (this.canvas) {
          this.renderer.renderFrame(img, img.width, img.height)
          this.onFrameInfo?.(img.width, img.height, approxLen, {
            rendererKind: this.renderer.getRendererKind(),
            displayP3: this.renderer.isDisplayP3(),
            codecId: 3,
          })
        }
        if (revokeBlob) URL.revokeObjectURL(srcUrl)
      }
      img.onerror = () => {
        if (revokeBlob) URL.revokeObjectURL(srcUrl)
      }
      img.src = srcUrl
      return
    }

    const isKey = pkt.packetType === 1
    if (this.waitingForKey && !isKey) return
    if (isKey) this.waitingForKey = false

    this.activeCodecId = pkt.codecId
    const dec = this.ensureDecoder(pkt.codecId)
    if (!dec) return
    const bytes = pkt.bytes && pkt.bytes.byteLength > 0 ? pkt.bytes : pkt.base64 ? base64ToUint8(pkt.base64) : null
    if (!bytes) return
    this.lastChunkBytes += bytes.byteLength
    try {
      dec.decode(
        new EncodedVideoChunk({
          type: isKey ? 'key' : 'delta',
          timestamp: pkt.timestampMs * 1000,
          data: bytes,
        })
      )
    } catch {
      this.waitingForKey = true
    }
  }

  private closeDecoderOnly() {
    if (this.decoder) {
      try {
        this.decoder.close()
      } catch {
        // ignore
      }
      this.decoder = null
    }
  }

  dispose() {
    this.closeDecoderOnly()
    this.renderer.dispose()
    this.canvas = null
    this.waitingForKey = true
  }
}

export class NativeAudioPlayer {
  private ctx: AudioContext | null = null
  private gain: GainNode | null = null
  private nextTime = 0
  private enabled = true
  private volume = 0.75

  setConfig(enabled: boolean, volumePercent: number) {
    this.enabled = enabled
    this.volume = Math.max(0, Math.min(1, volumePercent / 100))
    if (this.gain) {
      this.gain.gain.value = this.enabled ? this.volume : 0
    }
  }

  feedPcmInt16Bytes(bytes: Uint8Array, sampleRate = 48000, channels = 2) {
    if (!this.enabled || !bytes || bytes.byteLength === 0) return
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
      if (!AudioCtx) return
      this.ctx = new AudioCtx({ sampleRate })
      this.gain = this.ctx.createGain()
      this.gain.gain.value = this.volume
      this.gain.connect(this.ctx.destination)
      this.nextTime = this.ctx.currentTime + 0.04
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {})
    }
    const ch = channels === 1 ? 1 : 2
    const sampleFrames = Math.floor(bytes.byteLength / (2 * ch))
    if (sampleFrames <= 0) return

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const audioBuf = this.ctx.createBuffer(2, sampleFrames, sampleRate)
    const left = audioBuf.getChannelData(0)
    const right = audioBuf.getChannelData(1)
    for (let i = 0; i < sampleFrames; i++) {
      if (ch === 1) {
        const s = view.getInt16(i * 2, true) / 32768
        left[i] = s
        right[i] = s
      } else {
        left[i] = view.getInt16(i * 4, true) / 32768
        right[i] = view.getInt16(i * 4 + 2, true) / 32768
      }
    }

    const src = this.ctx.createBufferSource()
    src.buffer = audioBuf
    src.connect(this.gain!)
    const now = this.ctx.currentTime
    if (this.nextTime < now || this.nextTime > now + 0.25) {
      this.nextTime = now + 0.03
    }
    src.start(this.nextTime)
    this.nextTime += audioBuf.duration
  }

  feedPcmInt16Base64(base64: string, sampleRate = 48000, channels = 2) {
    if (!this.enabled || !base64) return
    this.feedPcmInt16Bytes(base64ToUint8(base64), sampleRate, channels)
  }

  dispose() {
    if (this.ctx) {
      this.ctx.close().catch(() => {})
      this.ctx = null
      this.gain = null
    }
  }
}
