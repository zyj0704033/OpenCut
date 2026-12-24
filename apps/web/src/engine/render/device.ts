import { FULLSCREEN } from './glsl.ts';

export type UniformValue = number | readonly number[] | Float32Array | WebGLTexture | Target;
export type Uniforms = Record<string, UniformValue>;
export type Format = 'rgba8' | 'rgba16f';
/** framebuffer 为 null 表示直接画到画布，这样的目标只能写不能读 */
export interface Target { readonly texture: WebGLTexture; readonly framebuffer: WebGLFramebuffer | null; readonly width: number; readonly height: number; readonly format: Format }
interface UniformSlot { location: WebGLUniformLocation; type: number; unit: number; /** 上次写入的值，相同则不再提交 */ last: Float32Array | null }
interface Program { id: WebGLProgram; uniforms: Map<string, UniformSlot> | null }
interface Uploaded { key: string; owner: string; texture: WebGLTexture; width: number; height: number; used: number; /** 可就地改写的存储尺寸；视频帧由浏览器决定，记为空 */ storage: string }

const isTarget = (v: unknown): v is Target => typeof v === 'object' && v !== null && 'framebuffer' in v;
const bytes = (t: Target) => t.width * t.height * (t.format === 'rgba8' ? 4 : 8);

const TRIANGLE_VERTEX = `#version 300 es
layout(location = 0) in vec2 aPoint; layout(location = 1) in vec4 aValue; out vec4 vValue;
void main() { vValue = aValue; gl_Position = vec4(aPoint * 2.0 - 1.0, 0.0, 1.0); }`;
const TRIANGLE_FRAGMENT = `#version 300 es
precision highp float; in vec4 vValue; out vec4 outColor; void main() { outColor = vValue; }`;

/** WebGL2 的薄封装：着色器、渲染目标池、上传纹理的缓存，以及上下文丢失后的整体重建 */
export class Device {
  readonly gl: WebGL2RenderingContext;
  readonly maxTexture: number;
  readonly halfFloat: boolean;
  private programs = new Map<string, Program>();
  private readonly free: Target[] = [];
  private readonly busy = new Set<Target>();
  private readonly uploads = new Map<string, Uploaded>();
  private statics = new Map<string, WebGLTexture>();
  private tick = 0;
  /** 当前绑定状态：相同的切换不再提交给驱动 */
  private bound: (WebGLTexture | null)[] = [];
  private unit = 0;
  private program: WebGLProgram | null = null;
  private frame: WebGLFramebuffer | null = null;
  private viewWidth = 0;
  private viewHeight = 0;
  private mixing: 'none' | 'over' | 'max' | null = null;
  private vertices: { array: WebGLVertexArrayObject; buffer: WebGLBuffer } | null = null;
  private plain: WebGLVertexArrayObject | null = null;
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  lost = false;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, onRestored: () => void) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前浏览器不支持 WebGL2，无法显示画面');
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.halfFloat = Boolean(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'));
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.programs.clear(); this.statics.clear(); this.uploads.clear(); this.busy.clear(); this.free.length = 0;
      this.setup();
      onRestored();
    });
    this.setup();
  }
  private setup(): void {
    const { gl } = this;
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as typeof this.parallel;
    gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
    this.bound = []; this.unit = 0; this.program = null; this.frame = null; this.viewWidth = this.viewHeight = 0; this.mixing = null; this.vertices = null;
    this.plain = gl.createVertexArray();
    gl.bindVertexArray(this.plain);
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.DITHER);
  }

  // ---------- 着色器 ----------

  /** 提交编译但不等待；真正使用时才查询结果，因此可提前预热 */
  warm(key: string, fragment: () => string, vertex = FULLSCREEN): Program {
    let p = this.programs.get(key);
    if (p) return p;
    const { gl } = this, id = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment()]] as const) {
      const shader = gl.createShader(type);
      if (!shader) continue;
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(id, shader); gl.deleteShader(shader);
    }
    gl.linkProgram(id);
    p = { id, uniforms: null };
    this.programs.set(key, p);
    return p;
  }
  /** 后台编译是否已完成；浏览器不支持查询时视为完成 */
  isWarm(p: Program): boolean { return p.uniforms !== null || !this.parallel || Boolean(this.gl.getProgramParameter(p.id, this.parallel.COMPLETION_STATUS_KHR)); }
  private link(key: string, p: Program): Map<string, UniformSlot> {
    if (p.uniforms) return p.uniforms;
    const { gl } = this;
    const uniforms = new Map<string, UniformSlot>();
    if (gl.isContextLost()) return uniforms;
    if (!gl.getProgramParameter(p.id, gl.LINK_STATUS)) {
      const logs = (gl.getAttachedShaders(p.id) ?? []).map((s) => gl.getShaderInfoLog(s)).join('\n');
      throw new Error(`着色器 ${key} 编译失败：${gl.getProgramInfoLog(p.id)}\n${logs}`);
    }
    let unit = 0;
    for (let i = 0; i < (gl.getProgramParameter(p.id, gl.ACTIVE_UNIFORMS) as number); i++) {
      const info = gl.getActiveUniform(p.id, i)!, name = info.name.replace('[0]', '');
      const sampler = info.type === gl.SAMPLER_2D || info.type === gl.SAMPLER_3D;
      uniforms.set(name, { location: gl.getUniformLocation(p.id, info.name)!, type: info.type, unit: sampler ? unit++ : -1, last: null });
    }
    this.use(p.id);
    for (const u of uniforms.values()) if (u.unit >= 0) gl.uniform1i(u.location, u.unit);
    return (p.uniforms = uniforms);
  }
  private use(id: WebGLProgram): void { if (this.program !== id) { this.gl.useProgram(id); this.program = id; } }
  private bindTexture(unit: number, kind: number, texture: WebGLTexture): void {
    if (this.bound[unit] === texture) return;
    if (this.unit !== unit) { this.gl.activeTexture(this.gl.TEXTURE0 + unit); this.unit = unit; }
    this.gl.bindTexture(kind, texture);
    this.bound[unit] = texture;
  }
  /** 之后要对这张纹理本身做操作（上传、设参数），必须让它成为当前绑定 */
  private editTexture(kind: number, texture: WebGLTexture): void { this.bound[this.unit] = null; this.bindTexture(this.unit, kind, texture); }
  private forget(texture: WebGLTexture): void { this.bound = this.bound.map((t) => (t === texture ? null : t)); this.gl.deleteTexture(texture); }
  private set(u: UniformSlot, value: UniformValue): void {
    const { gl } = this;
    if (u.unit >= 0) { this.bindTexture(u.unit, u.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, isTarget(value) ? value.texture : value as WebGLTexture); return; }
    const v = value as number | ArrayLike<number>, n = typeof v === 'number' ? 1 : v.length;
    let { last } = u, same = last !== null && last.length === n;
    if (!same) last = u.last = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = Math.fround(typeof v === 'number' ? v : v[i]!); if (last![i] !== x) { last![i] = x; same = false; } }
    if (same) return;
    switch (u.type) {
      case gl.FLOAT: gl.uniform1fv(u.location, last!); return;
      case gl.FLOAT_VEC2: gl.uniform2fv(u.location, last!); return;
      case gl.FLOAT_VEC3: gl.uniform3fv(u.location, last!); return;
      case gl.FLOAT_VEC4: gl.uniform4fv(u.location, last!); return;
      case gl.INT: case gl.BOOL: gl.uniform1i(u.location, last![0]!); return;
      case gl.FLOAT_MAT3: gl.uniformMatrix3fv(u.location, false, last!); return;
      default: throw new Error(`未支持的 uniform 类型 ${u.type}`);
    }
  }
  private blending(mode: 'none' | 'over' | 'max'): void {
    if (this.mixing === mode) return;
    const { gl } = this;
    if (mode === 'none') gl.disable(gl.BLEND);
    else {
      gl.enable(gl.BLEND);
      gl.blendEquation(mode === 'max' ? gl.MAX : gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, mode === 'max' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    }
    this.mixing = mode;
  }
  private drawTo(target: Target | null): void {
    const { gl } = this, buffer = target?.framebuffer ?? null, w = target?.width ?? gl.drawingBufferWidth, h = target?.height ?? gl.drawingBufferHeight;
    if (this.frame !== buffer) { gl.bindFramebuffer(gl.FRAMEBUFFER, buffer); this.frame = buffer; }
    if (this.viewWidth !== w || this.viewHeight !== h) { gl.viewport(0, 0, w, h); this.viewWidth = w; this.viewHeight = h; }
  }
  private prepare(key: string, fragment: () => string, vertex: string | undefined, target: Target | null, uniforms: Uniforms): void {
    const p = this.warm(key, fragment, vertex), slots = this.link(key, p);
    this.use(p.id);
    for (const [name, slot] of slots) {
      // 画布自下而上存放，直接画到画布时翻转
      const value = name === 'uFlip' ? (target?.framebuffer ? 1 : -1) : uniforms[name];
      if (value !== undefined) this.set(slot, value);
      else if (slot.unit >= 0) throw new Error(`${key} 缺少纹理 ${name}`);
    }
    this.drawTo(target);
  }
  /** 执行一次绘制。target 为 null 时画到画布；over 为按预乘 alpha 叠加，否则直接覆盖 */
  pass(key: string, fragment: () => string, target: Target | null, uniforms: Uniforms, options: { vertex?: string; over?: boolean } = {}): void {
    if (this.lost) return;
    const { gl } = this;
    this.prepare(key, fragment, options.vertex, target, uniforms);
    this.blending(options.over ? 'over' : 'none');
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  /** 画一组三角形，重叠处取较大值。每个顶点 6 个数：位置 uv（左上为原点）与四个通道的值 */
  triangles(target: Target, data: Float32Array): void {
    if (this.lost || !data.length) return;
    const { gl } = this;
    this.prepare('triangles', () => TRIANGLE_FRAGMENT, TRIANGLE_VERTEX, target, {});
    if (!this.vertices) {
      this.vertices = { array: gl.createVertexArray(), buffer: gl.createBuffer() };
      gl.bindVertexArray(this.vertices.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices.buffer);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
    } else { gl.bindVertexArray(this.vertices.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices.buffer); }
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    this.blending('max');
    gl.drawArrays(gl.TRIANGLES, 0, data.length / 6);
    gl.bindVertexArray(this.plain);
  }

  // ---------- 渲染目标 ----------

  acquire(width: number, height: number, format: Format = 'rgba8'): Target {
    const w = Math.max(1, Math.min(this.maxTexture, Math.round(width))), h = Math.max(1, Math.min(this.maxTexture, Math.round(height)));
    const f = this.halfFloat ? format : 'rgba8';
    const at = this.free.findLastIndex((t) => t.width === w && t.height === h && t.format === f);
    let t = at >= 0 ? this.free.splice(at, 1)[0]! : undefined;
    if (!t) {
      const { gl } = this, texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
      this.editTexture(gl.TEXTURE_2D, texture);
      if (f === 'rgba8') gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      this.sampling(gl.TEXTURE_2D);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer); this.frame = framebuffer;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      t = { texture, framebuffer, width: w, height: h, format: f };
    }
    this.busy.add(t);
    return t;
  }
  /** 取一个已清空（或填充纯色）的目标 */
  cleared(width: number, height: number, color: readonly [number, number, number, number] = [0, 0, 0, 0]): Target {
    const t = this.acquire(width, height);
    this.clear(t, color);
    return t;
  }
  /** 整幅填色，比画一个四边形省得多 */
  clear(target: Target, color: readonly [number, number, number, number] = [0, 0, 0, 0]): void {
    const { gl } = this;
    this.drawTo(target);
    gl.clearColor(...color); gl.clear(gl.COLOR_BUFFER_BIT);
  }
  /** 画布本身作为目标：没有任何步骤要读回画面时，省去最后一次整幅拷贝 */
  screen(): Target { const { gl } = this; return { texture: null as unknown as WebGLTexture, framebuffer: null, width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, format: 'rgba8' }; }
  readPixel(x: number, y: number): Uint8Array {
    const { gl } = this, out = new Uint8Array(4);
    if (this.frame) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.frame = null; }
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }
  /** 常驻目标：不参与回收，随设备一起销毁 */
  pinned(width: number, height: number): Target { const t = this.acquire(width, height); this.busy.delete(t); return t; }
  release(...targets: (Target | null | undefined)[]): void {
    for (const t of targets) if (t && this.busy.delete(t)) this.free.push(t);
  }
  private destroy(t: Target): void { this.forget(t.texture); this.gl.deleteFramebuffer(t.framebuffer); if (this.frame === t.framebuffer) this.frame = null; }

  // ---------- 上传 ----------

  private sampling(kind: number): void {
    const { gl } = this;
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (kind === gl.TEXTURE_3D) gl.texParameteri(kind, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }
  /** 上传一帧画面。slot 内容键不变时复用；画面来源已失效则返回 null */
  upload(slot: string, key: string, source: TexImageSource, size: { width: number; height: number }, owner = ''): WebGLTexture | null {
    const { gl } = this;
    let entry = this.uploads.get(slot);
    if (entry && entry.key === key) { entry.used = this.tick; return entry.texture; }
    entry ??= { key: '', owner, texture: gl.createTexture(), width: 0, height: 0, used: 0, storage: '' };
    this.editTexture(gl.TEXTURE_2D, entry.texture);
    try {
      const k = this.maxTexture / Math.max(size.width, size.height);
      let image = source;
      if (k < 1) {
        const small = new OffscreenCanvas(Math.max(1, Math.floor(size.width * k)), Math.max(1, Math.floor(size.height * k)));
        small.getContext('2d')!.drawImage(source as CanvasImageSource, 0, 0, small.width, small.height);
        image = small;
      }
      // 尺寸未变时写入原有存储。视频帧除外：浏览器对它的 texImage2D 有显卡内直接拷贝的通道
      const storage = typeof VideoFrame !== 'undefined' && image instanceof VideoFrame ? '' : `${(image as ImageBitmap).width}x${(image as ImageBitmap).height}`;
      if (storage && storage === entry.storage) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
      else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image); if (!entry.width) this.sampling(gl.TEXTURE_2D); }
      entry.storage = storage;
    } catch {
      if (!this.uploads.has(slot)) this.forget(entry.texture);
      return null;
    }
    Object.assign(entry, { key, owner, width: size.width, height: size.height, used: this.tick });
    this.uploads.set(slot, entry);
    return entry.texture;
  }
  /** 该 slot 最近一次上传的内容，用于新帧未到时保持上一帧 */
  latest(slot: string, owner: string): { texture: WebGLTexture; width: number; height: number } | null {
    const e = this.uploads.get(slot);
    if (!e || e.owner !== owner) return null;
    e.used = this.tick;
    return e;
  }
  /** 数据纹理（曲线、三维查找表）。同一 key 只生成一次；数量超过上限时淘汰最早的 */
  data(key: string, make: () => { size: readonly [number, number] | readonly [number, number, number]; pixels: Float32Array }): WebGLTexture {
    const found = this.statics.get(key);
    if (found) { this.statics.delete(key); this.statics.set(key, found); return found; }
    const { gl } = this, { size, pixels } = make(), texture = gl.createTexture(), kind = size.length === 3 ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    this.editTexture(kind, texture);
    // 数据纹理不是图像：三维纹理不接受预乘标志，二维也不应被改写
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (size.length === 3) gl.texImage3D(kind, 0, gl.RGBA16F, size[0], size[1], size[2], 0, gl.RGBA, gl.FLOAT, pixels);
    else gl.texImage2D(kind, 0, gl.RGBA16F, size[0], size[1], 0, gl.RGBA, gl.FLOAT, pixels);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.sampling(kind);
    this.statics.set(key, texture);
    if (this.statics.size > 96) { const [old, t] = this.statics.entries().next().value!; this.forget(t); this.statics.delete(old); }
    return texture;
  }

  // ---------- 一帧的收尾 ----------

  /** 收回全部目标，按预算释放空闲显存，清理久未使用的上传纹理 */
  endFrame(viewBytes: number): void {
    this.release(...this.busy);
    this.tick++;
    let total = this.free.reduce((n, t) => n + bytes(t), 0);
    while (this.free.length > 4 && total > viewBytes * 10) { const t = this.free.shift()!; total -= bytes(t); this.destroy(t); }
    for (const [slot, e] of this.uploads) if (this.tick - e.used > 90) { this.forget(e.texture); this.uploads.delete(slot); }
  }
  dispose(): void {
    const { gl } = this;
    for (const t of [...this.free, ...this.busy]) this.destroy(t);
    for (const e of this.uploads.values()) gl.deleteTexture(e.texture);
    for (const t of this.statics.values()) gl.deleteTexture(t);
    for (const p of this.programs.values()) gl.deleteProgram(p.id);
    this.free.length = 0; this.busy.clear(); this.uploads.clear(); this.statics.clear(); this.programs.clear();
    this.lost = true;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
