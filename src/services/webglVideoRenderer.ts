/**
 * Hardware-accelerated WebGL2 GPU texture presenter with AMD FidelityFX CAS
 * (Contrast Adaptive Sharpening) and automatic Display-P3 / Canvas2D fallback.
 */

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAG_SRC = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uSharpness;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec3 c = texture(uTex, vUv).rgb;
  if (uSharpness <= 0.005) {
    fragColor = vec4(c, 1.0);
    return;
  }

  vec3 n = texture(uTex, vUv + vec2(0.0, uTexelSize.y)).rgb;
  vec3 s = texture(uTex, vUv - vec2(0.0, uTexelSize.y)).rgb;
  vec3 w = texture(uTex, vUv - vec2(uTexelSize.x, 0.0)).rgb;
  vec3 e = texture(uTex, vUv + vec2(uTexelSize.x, 0.0)).rgb;

  vec3 mn = min(min(min(n, s), min(w, e)), c);
  vec3 mx = max(max(max(n, s), max(w, e)), c);

  // Adaptive local contrast weight (AMD CAS approximation)
  vec3 amp = clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0);
  amp = sqrt(amp);
  float peak = mix(-0.08, -0.185, clamp(uSharpness, 0.0, 1.0));
  vec3 weight = amp * peak;

  vec3 sharpened = ((n + s + w + e) * weight + c) / max(vec3(1e-4), 1.0 + 4.0 * weight);
  fragColor = vec4(clamp(sharpened, 0.0, 1.0), 1.0);
}
`

export type VideoRendererKind = 'webgl2-cas' | 'canvas2d'

export class WebGLVideoRenderer {
  private canvas: HTMLCanvasElement | null = null
  private gl: WebGL2RenderingContext | null = null
  private ctx2d: CanvasRenderingContext2D | null = null
  private program: WebGLProgram | null = null
  private texture: WebGLTexture | null = null
  private vao: WebGLVertexArrayObject | null = null
  private vbo: WebGLBuffer | null = null
  private uTexelLoc: WebGLUniformLocation | null = null
  private uSharpnessLoc: WebGLUniformLocation | null = null
  private sharpness = 0.35
  private displayP3 = false
  private kind: VideoRendererKind = 'canvas2d'
  private lastWidth = 0
  private lastHeight = 0

  attachCanvas(canvas: HTMLCanvasElement | null) {
    if (this.canvas === canvas) return
    this.releaseResources()
    this.canvas = canvas
    if (!canvas) return

    try {
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        desynchronized: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      }) as WebGL2RenderingContext | null

      if (gl && this.initProgram(gl)) {
        this.gl = gl
        this.kind = 'webgl2-cas'
        try {
          if ('drawingBufferColorSpace' in gl) {
            ;(gl as any).drawingBufferColorSpace = 'display-p3'
            this.displayP3 = (gl as any).drawingBufferColorSpace === 'display-p3'
          }
        } catch {
          this.displayP3 = false
        }
        return
      }
    } catch {
      // fall through to Canvas 2D
    }

    this.gl = null
    this.ctx2d = canvas.getContext('2d', { alpha: false })
    this.kind = 'canvas2d'
    this.displayP3 = false
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type)
    if (!sh) return null
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh)
      return null
    }
    return sh
  }

  private initProgram(gl: WebGL2RenderingContext): boolean {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs)
      if (fs) gl.deleteShader(fs)
      return false
    }

    const prog = gl.createProgram()
    if (!prog) {
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      return false
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog)
      return false
    }

    const vao = gl.createVertexArray()
    const vbo = gl.createBuffer()
    const tex = gl.createTexture()
    if (!vao || !vbo || !tex) {
      gl.deleteProgram(prog)
      return false
    }

    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    )
    const posLoc = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(posLoc)
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)

    this.program = prog
    this.vao = vao
    this.vbo = vbo
    this.texture = tex
    this.uTexelLoc = gl.getUniformLocation(prog, 'uTexelSize')
    this.uSharpnessLoc = gl.getUniformLocation(prog, 'uSharpness')
    return true
  }

  setSharpness(level01: number) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0.35))
    this.sharpness = clamped
  }

  getRendererKind(): VideoRendererKind {
    return this.kind
  }

  isDisplayP3(): boolean {
    return this.displayP3
  }

  redrawLastFrame(): boolean {
    const gl = this.gl
    if (!gl || !this.program || !this.texture || !this.vao || gl.isContextLost()) return false
    if (this.lastWidth <= 0 || this.lastHeight <= 0) return false
    gl.viewport(0, 0, this.lastWidth, this.lastHeight)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    if (this.uTexelLoc) gl.uniform2f(this.uTexelLoc, 1 / this.lastWidth, 1 / this.lastHeight)
    if (this.uSharpnessLoc) gl.uniform1f(this.uSharpnessLoc, this.sharpness)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    return true
  }

  renderFrame(
    source: CanvasImageSource,
    width: number,
    height: number
  ) {
    if (!this.canvas || width <= 0 || height <= 0) return
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }

    const gl = this.gl
    if (gl && this.program && this.texture && this.vao && !gl.isContextLost()) {
      this.lastWidth = width
      this.lastHeight = height
      gl.viewport(0, 0, width, height)
      gl.useProgram(this.program)
      gl.bindVertexArray(this.vao)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as any)
      if (this.uTexelLoc) gl.uniform2f(this.uTexelLoc, 1 / width, 1 / height)
      if (this.uSharpnessLoc) gl.uniform1f(this.uSharpnessLoc, this.sharpness)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      return
    }

    if (!this.ctx2d && this.canvas) {
      this.ctx2d = this.canvas.getContext('2d', { alpha: false })
      this.kind = 'canvas2d'
    }
    this.ctx2d?.drawImage(source, 0, 0, width, height)
  }

  private releaseResources() {
    const gl = this.gl
    if (gl) {
      try {
        if (this.texture) gl.deleteTexture(this.texture)
        if (this.vbo) gl.deleteBuffer(this.vbo)
        if (this.vao) gl.deleteVertexArray(this.vao)
        if (this.program) gl.deleteProgram(this.program)
      } catch {
        // ignore cleanup error
      }
    }
    this.gl = null
    this.ctx2d = null
    this.program = null
    this.texture = null
    this.vao = null
    this.vbo = null
    this.uTexelLoc = null
    this.uSharpnessLoc = null
  }

  dispose() {
    this.releaseResources()
    this.canvas = null
  }
}
