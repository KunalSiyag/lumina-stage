import type { RgbaImage } from '../../shared/image/rgba';
import { layerOffset, planeScale, type PointerState } from './motion';

const VERTEX_SOURCE = `#version 300 es
in vec2 a_pos;
uniform vec2 u_scale;
uniform vec2 u_offset;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos * u_scale + u_offset, 0.0, 1.0);
}`;

const FRAGMENT_SOURCE = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 out_color;
void main() { out_color = texture(u_tex, v_uv); }`;

/** What the viewer needs per plane: the band image, its parallax amplitude, and whether it shows. */
export interface RenderLayerInput {
  image: RgbaImage;
  amp: number;
  visible: boolean;
}

export interface ParallaxRendererInfo {
  api: 'webgl2';
  version: string;
  vendor: string;
  renderer: string;
  canvasWidth: number;
  canvasHeight: number;
}

const CLEAR_COLOR: [number, number, number] = [0x06 / 255, 0x08 / 255, 0x0b / 255];

function compile(gl: WebGL2RenderingContext, kind: number, source: string): WebGLShader {
  const shader = gl.createShader(kind);
  if (!shader) throw new Error('The WebGL2 shader could not be created.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`The WebGL2 shader did not compile: ${log ?? 'unknown error'}`);
  }
  return shader;
}

/**
 * WebGL2 multi-plane diorama: one textured quad per depth band, drawn far-to-near with straight
 * alpha blending, every plane scaled past the canvas so its parallax shift never reveals the
 * background. The drawing buffer is preserved so frames can be hashed.
 */
export class ParallaxRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly buffer: WebGLBuffer;
  private readonly locations: { position: number; scale: WebGLUniformLocation | null; offset: WebGLUniformLocation | null; texture: WebGLUniformLocation | null };
  private textures: WebGLTexture[] = [];
  private layers: readonly RenderLayerInput[] = [];
  private layersVersion = 0;
  private drawnVersion = -1;
  private pointer: PointerState = { x: 0, y: 0 };
  private frame = 0;
  private running = false;
  private readonly debugInfo: WEBGL_debug_renderer_info | null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser, so the diorama viewer cannot open.');
    this.gl = gl;
    this.debugInfo = gl.getExtension('WEBGL_debug_renderer_info');

    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
    const program = gl.createProgram();
    if (!program) throw new Error('The WebGL2 program could not be created.');
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`The WebGL2 program did not link: ${log ?? 'unknown error'}`);
    }
    this.program = program;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('The WebGL2 vertex buffer could not be created.');
    this.buffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.locations = {
      position: gl.getAttribLocation(program, 'a_pos'),
      scale: gl.getUniformLocation(program, 'u_scale'),
      offset: gl.getUniformLocation(program, 'u_offset'),
      texture: gl.getUniformLocation(program, 'u_tex'),
    };
    gl.enableVertexAttribArray(this.locations.position);
    gl.vertexAttribPointer(this.locations.position, 2, gl.FLOAT, false, 0, 0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.resize();
  }

  /** The context identity the automation surface reports (never the key, never mutable state). */
  info(): ParallaxRendererInfo {
    const gl = this.gl;
    const unmasked = this.debugInfo;
    return {
      api: 'webgl2',
      version: String(gl.getParameter(gl.VERSION)),
      vendor: String(unmasked ? gl.getParameter(unmasked.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
      renderer: String(unmasked ? gl.getParameter(unmasked.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
      canvasWidth: gl.drawingBufferWidth,
      canvasHeight: gl.drawingBufferHeight,
    };
  }

  /** Swaps the planes; images are re-uploaded only when the band images themselves changed. */
  setLayers(layers: readonly RenderLayerInput[]): void {
    if (this.layers === layers) return;
    const sameImages =
      this.layers.length === layers.length && this.layers.every((layer, index) => layer.image === layers[index]!.image);
    if (!sameImages) this.layersVersion += 1;
    this.layers = layers;
  }

  setPointer(pointer: PointerState): void {
    this.pointer = pointer;
  }

  /** Uploads the layer textures once per `setLayers` change, then re-renders. */
  private uploadLayers(): void {
    const gl = this.gl;
    for (const texture of this.textures) gl.deleteTexture(texture);
    this.textures = this.layers.map((layer) => {
      const texture = gl.createTexture();
      if (!texture) throw new Error('The WebGL2 texture could not be created.');
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        layer.image.width,
        layer.image.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        layer.image.data as Uint8ClampedArray<ArrayBuffer>,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    });
    this.drawnVersion = this.layersVersion;
  }

  /** Matches the drawing buffer to the CSS size (device pixels capped at 1.5 like the Relight preview). */
  resize(): void {
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round((this.canvas.clientWidth || 960) * scale));
    const height = Math.max(1, Math.round((this.canvas.clientHeight || 540) * scale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);
    this.render();
  }

  /** One frame: clear, then far-to-near blended quads with each layer's parallax offset. */
  render(): void {
    const gl = this.gl;
    if (this.layersVersion !== this.drawnVersion) this.uploadLayers();
    gl.clearColor(CLEAR_COLOR[0], CLEAR_COLOR[1], CLEAR_COLOR[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(this.locations.position);
    gl.vertexAttribPointer(this.locations.position, 2, gl.FLOAT, false, 0, 0);
    for (let index = this.layers.length - 1; index >= 0; index -= 1) {
      const layer = this.layers[index]!;
      if (!layer.visible) continue;
      const texture = this.textures[index];
      if (!texture) continue;
      const offset = layerOffset(layer.amp, this.pointer);
      const scale = planeScale(layer.amp);
      // Clip space spans 2 per axis; the transform is a fraction of the canvas, y downwards.
      if (this.locations.scale) gl.uniform2f(this.locations.scale, scale, scale);
      if (this.locations.offset) gl.uniform2f(this.locations.offset, offset.x * 2, -offset.y * 2);
      if (this.locations.texture) gl.uniform1i(this.locations.texture, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.render();
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  dispose(): void {
    this.stop();
    const gl = this.gl;
    for (const texture of this.textures) gl.deleteTexture(texture);
    this.textures = [];
    this.layersVersion += 1;
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
  }
}
