import {
  buildScene, catalog, clipBox, ease, forEachLayer, isPictureClip, resolveParams,
  type Draft, type Scene, type SceneLayer, type StickerClip, type TextClip,
} from '@opencut/core';
import type { FrameRequest, MediaFrame, RenderOptions, Renderer, RendererDeps } from '@/contracts';
import { FILTERS, IDENTITY, LAYER, POST, TRANSITION, VERTEX } from './shaders.ts';

interface Program { id: WebGLProgram; uniforms: Map<string, WebGLUniformLocation | null> }
interface Target { texture: WebGLTexture; framebuffer: WebGLFramebuffer }
type Drawn = { texture: WebGLTexture; width: number; height: number; rotation: number } | null;

const isContent = (l: SceneLayer): l is SceneLayer<TextClip | StickerClip> => l.clip.type === 'text' || l.clip.type === 'sticker';

export class WebglRenderer implements Renderer {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly deps: RendererDeps;
  private readonly gl: WebGL2RenderingContext;
  private layer!: Program; private post!: Program; private transition!: Program;
  private targets: Target[] = [];
  private free: Target[] = [];
  private readonly textures = new Map<string, { key: string; texture: WebGLTexture; used: number }>();
  private tick = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly restored = new Set<() => void>();
  private width = 2; private height = 2;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, deps: RendererDeps) {
    this.canvas = canvas; this.deps = deps;
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => { this.setup(); this.restored.forEach((l) => l()); });
    this.setup();
  }

  private setup(): void {
    const { gl } = this;
    this.textures.clear(); this.targets = []; this.free = [];
    [this.layer, this.post, this.transition] = [LAYER, POST, TRANSITION].map((s) => this.program(s)) as [Program, Program, Program];
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }
  private program(fragment: string): Program {
    const { gl } = this, id = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(id, shader);
    }
    gl.bindAttribLocation(id, 0, 'pos');
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`着色器编译失败: ${gl.getProgramInfoLog(id)} ${gl.getAttachedShaders(id)?.map((s) => gl.getShaderInfoLog(s)).join('\n')}`);
    return { id, uniforms: new Map() };
  }
  private at(p: Program, name: string): WebGLUniformLocation | null {
    if (!p.uniforms.has(name)) p.uniforms.set(name, this.gl.getUniformLocation(p.id, name));
    return p.uniforms.get(name)!;
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    this.canvas.width = width; this.canvas.height = height;
    for (const t of this.targets) { this.gl.deleteTexture(t.texture); this.gl.deleteFramebuffer(t.framebuffer); }
    this.targets = []; this.free = [];
  }

  render(draft: Draft, sequenceId: string, timeMs: number, options: RenderOptions = {}): Promise<void> {
    const run = async () => {
      const scene = buildScene(draft, sequenceId, timeMs);
      const frames = new Map<string, MediaFrame | null>();
      const content: SceneLayer<TextClip | StickerClip>[] = [];
      const jobs: Promise<unknown>[] = [];
      this.visit(scene, (l) => {
        if (isContent(l)) content.push(l);
        const request = this.request(l);
        if (request && !frames.has(request.stream)) { frames.set(request.stream, null); jobs.push(this.deps.frames.getFrame(request).then((f) => { frames.set(request.stream, f); })); }
      });
      if (content.length) jobs.push(this.deps.content.prepare(draft, content));
      await Promise.all(jobs);
      this.draw(draft, scene, options, (r) => frames.get(r.stream) ?? null);
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
  renderNow(draft: Draft, sequenceId: string, timeMs: number, options: RenderOptions = {}): boolean {
    const scene = buildScene(draft, sequenceId, timeMs);
    const content: SceneLayer<TextClip | StickerClip>[] = [];
    this.visit(scene, (l) => { if (isContent(l)) content.push(l); });
    if (content.length) void this.deps.content.prepare(draft, content);
    let ready = true;
    this.draw(draft, scene, options, (r) => { const f = this.deps.frames.peekFrame(r); if (!f) ready = false; return f; });
    return ready;
  }
  private visit(scene: Scene, fn: (l: SceneLayer) => void): void {
    if (scene.backgroundLayer) fn(scene.backgroundLayer);
    forEachLayer(scene, fn);
  }
  private request(l: SceneLayer): FrameRequest | null {
    return (l.clip.type === 'video' || l.clip.type === 'image') && l.asset ? { asset: l.asset, sourceMs: l.sourceMs, stream: l.clip.id } : null;
  }

  // ---------- 绘制 ----------

  private acquire(): Target {
    const { gl } = this;
    let t = this.free.pop();
    if (!t) {
      const texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.sampling();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      t = { texture, framebuffer };
      this.targets.push(t);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.framebuffer);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return t;
  }
  private sampling(): void {
    const { gl } = this;
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  private upload(slot: string, key: string, source: TexImageSource): WebGLTexture {
    const { gl } = this;
    let entry = this.textures.get(slot);
    if (!entry) this.textures.set(slot, (entry = { key: '', texture: gl.createTexture(), used: 0 }));
    entry.used = this.tick;
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    if (entry.key !== key) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source); this.sampling(); entry.key = key; }
    return entry.texture;
  }

  private draw(draft: Draft, scene: Scene, options: RenderOptions, frame: (r: FrameRequest) => MediaFrame | null): void {
    const { gl } = this;
    this.tick++;
    gl.viewport(0, 0, this.width, this.height);
    // 素材帧在下一次请求前有效，先全部上传
    const drawn = new Map<string, Drawn>();
    this.visit(scene, (l) => {
      const request = this.request(l);
      if (!request || drawn.has(l.clip.id)) return;
      const f = frame(request);
      drawn.set(l.clip.id, f && { texture: this.upload(l.clip.id, f.key, f.source), width: f.width, height: f.height, rotation: f.rotation });
    });
    const result = this.compose(draft, scene, options, drawn);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    this.fullscreen(result.texture, 0, 1, 0, true);
    this.free = [...this.targets];
    for (const [slot, t] of this.textures) if (this.tick - t.used > 120) { gl.deleteTexture(t.texture); this.textures.delete(slot); }
  }

  private compose(draft: Draft, scene: Scene, options: RenderOptions, drawn: Map<string, Drawn>): Target {
    const { gl } = this;
    let target = this.acquire();
    if (scene.background) {
      const c = scene.background.type === 'color' ? scene.background.color : '#000000', n = (i: number) => parseInt(c.slice(i, i + 2), 16) / 255;
      gl.clearColor(n(1), n(3), n(5), 1); gl.clear(gl.COLOR_BUFFER_BIT);
      const source = scene.backgroundLayer && drawn.get(scene.backgroundLayer.clip.id);
      if (source && scene.background.type === 'blur') {
        const cover = this.acquire(), k = Math.max(scene.width / source.width, scene.height / source.height);
        this.quad(source.texture, { cx: scene.width / 2, cy: scene.height / 2, width: source.width * k, height: source.height * k, rotation: 0 }, scene, { rotation: source.rotation });
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        this.fullscreen(cover.texture, 1, 0.3 + scene.background.amount, 0, false);
        this.free.push(cover);
      }
    }
    for (const item of scene.items) {
      if (item.kind === 'transition') {
        const [a, b] = [item.from, item.to].map((l) => { const t = this.acquire(); this.paint(draft, scene, l, options, drawn, t); return t; }) as [Target, Target];
        const params = resolveParams(catalog.get(item.transition.resourceId), item.transition.params);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        const p = this.transition;
        gl.useProgram(p.id);
        gl.uniformMatrix3fv(this.at(p, 'uMatrix'), false, FULL);
        gl.uniform1i(this.at(p, 'uFrom'), 0); gl.uniform1i(this.at(p, 'uTo'), 1);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, b.texture);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a.texture);
        gl.uniform1f(this.at(p, 'uProgress'), item.progress);
        gl.uniform1i(this.at(p, 'uKind'), item.transition.resourceId === 'transition_push' ? 1 : 0);
        const d = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] }[String(params.direction ?? 'left')] ?? [-1, 0];
        gl.uniform2f(this.at(p, 'uDirection'), d[0]!, d[1]!);
        this.over(); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        this.free.push(a, b);
        continue;
      }
      const { layer } = item, { clip } = layer;
      if (options.hiddenClipIds?.has(clip.id)) continue;
      if (clip.type === 'effect' || clip.type === 'filter') {
        if (options.bypassLooks) continue;
        const next = this.acquire();
        if (clip.type === 'filter') this.fullscreen(target.texture, 3, clip.intensity, 0, true, FILTERS[clip.resourceId]);
        else this.effect(target.texture, clip.resourceId, clip.params, layer.localMs);
        this.free.push(target); target = next;
      } else if (clip.type !== 'adjustment') this.paint(draft, scene, layer, options, drawn, target);
    }
    return target;
  }
  private effect(texture: WebGLTexture, id: string, params: Record<string, unknown>, timeMs: number): void {
    const p = resolveParams(catalog.get(id), params as never);
    this.fullscreen(texture, id === 'effect_blur' ? 1 : id === 'effect_rgb_split' ? 2 : 0, Number(p.intensity ?? 0), (timeMs / 1000) * (0.2 + Number(p.speed ?? 0.5)), true);
  }

  /** 把一个有画面的图层画到目标上 */
  private paint(draft: Draft, scene: Scene, layer: SceneLayer, options: RenderOptions, drawn: Map<string, Drawn>, target: Target): void {
    const { gl } = this, { clip } = layer;
    let { opacity, zoom } = motion(layer);
    if (isContent(layer)) {
      const raster = this.deps.content.render(draft, layer, { width: this.width, height: this.height });
      if (!raster) return;
      const texture = this.upload(clip.id, raster.key, raster.source), t = layer.clip.transform;
      const w = (raster.width / raster.resolution) * t.scale * t.stretchX * zoom, h = (raster.height / raster.resolution) * t.scale * t.stretchY * zoom;
      const dx = (0.5 - raster.originX / raster.width) * w, dy = (0.5 - raster.originY / raster.height) * h, a = (t.rotation * Math.PI) / 180;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      this.quad(texture, { cx: scene.width * (0.5 + t.x) + dx * Math.cos(a) - dy * Math.sin(a), cy: scene.height * (0.5 + t.y) + dx * Math.sin(a) + dy * Math.cos(a), width: w, height: h, rotation: t.rotation }, scene, { opacity: layer.clip.opacity * opacity });
      return;
    }
    if (!isPictureClip(clip)) return;
    let source = drawn.get(clip.id) ?? null, inner: Target | null = null;
    if (layer.children) { inner = this.compose(draft, layer.children, options, drawn); source = { texture: inner.texture, width: scene.width, height: scene.height, rotation: 0 }; }
    if (!source) return;
    let texture = source.texture, { rotation } = source;
    const size = { width: source.width, height: source.height };
    const box = clipBox(clip, scene, size);
    const color = options.bypassLooks ? null : clip.color, filter = options.bypassLooks ? null : clip.filter;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    this.quad(texture, { ...box, width: box.width * zoom, height: box.height * zoom }, scene, {
      rotation, flipY: inner !== null, opacity: clip.opacity * opacity, crop: [clip.crop.left, clip.crop.top, clip.crop.right, clip.crop.bottom],
      flip: [clip.flip.horizontal, clip.flip.vertical], adjust: color ? [color.brightness / 100, color.contrast / 100, color.saturation / 100] : [0, 0, 0],
      filter: filter ? [FILTERS[filter.resourceId] ?? IDENTITY, filter.intensity] : undefined,
    });
    if (inner) this.free.push(inner);
  }

  private quad(texture: WebGLTexture, box: { cx: number; cy: number; width: number; height: number; rotation: number }, scene: Scene, o: { rotation?: number; flipY?: boolean; opacity?: number; crop?: number[]; flip?: [boolean, boolean]; adjust?: number[]; filter?: [Float32Array, number] | undefined }): void {
    const { gl } = this, p = this.layer, a = (box.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), sx = 2 / scene.width, sy = -2 / scene.height;
    gl.useProgram(p.id);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniformMatrix3fv(this.at(p, 'uMatrix'), false, [box.width * c * sx, box.width * s * sy, 0, -box.height * s * sx, box.height * c * sy, 0, box.cx * sx - 1, box.cy * sy + 1, 1]);
    const flip = [o.flip?.[0] ? 1 : 0, (o.flip?.[1] ? 1 : 0) ^ (o.flipY ? 1 : 0)];
    gl.uniform4fv(this.at(p, 'uCrop'), o.crop ?? [0, 0, 0, 0]);
    gl.uniform2f(this.at(p, 'uFlip'), flip[0]!, flip[1]!);
    gl.uniform1i(this.at(p, 'uRotation'), o.rotation ?? 0);
    gl.uniform1f(this.at(p, 'uOpacity'), o.opacity ?? 1);
    gl.uniform3fv(this.at(p, 'uAdjust'), o.adjust ?? [0, 0, 0]);
    gl.uniformMatrix4fv(this.at(p, 'uFilter'), false, o.filter?.[0] ?? IDENTITY);
    gl.uniform1f(this.at(p, 'uFilterAmount'), o.filter?.[1] ?? 0);
    this.over();
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  private fullscreen(texture: WebGLTexture, kind: number, amount: number, time: number, replace: boolean, filter: Float32Array<ArrayBufferLike> = IDENTITY): void {
    const { gl } = this, p = this.post;
    gl.useProgram(p.id);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniformMatrix3fv(this.at(p, 'uMatrix'), false, FULL);
    gl.uniform2f(this.at(p, 'uSize'), this.width, this.height);
    gl.uniform1i(this.at(p, 'uKind'), kind); gl.uniform1f(this.at(p, 'uAmount'), amount); gl.uniform1f(this.at(p, 'uTime'), time);
    gl.uniformMatrix4fv(this.at(p, 'uFilter'), false, filter);
    if (replace) gl.blendFunc(gl.ONE, gl.ZERO); else this.over();
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  private over(): void { this.gl.blendFunc(this.gl.ONE, this.gl.ONE_MINUS_SRC_ALPHA); }

  readPixel(x: number, y: number): [number, number, number, number] {
    const { gl } = this, out = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(Math.round(x), this.height - 1 - Math.round(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [out[0]!, out[1]!, out[2]!, out[3]!];
  }
  onRestored(listener: () => void): () => void { this.restored.add(listener); return () => { this.restored.delete(listener); }; }
  dispose(): void {
    const { gl } = this;
    for (const t of this.targets) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.framebuffer); }
    for (const t of this.textures.values()) gl.deleteTexture(t.texture);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
const FULL = new Float32Array([2, 0, 0, 0, 2, 0, 0, 0, 1]);

function motion(layer: SceneLayer): { opacity: number; zoom: number } {
  let opacity = 1, zoom = 1;
  for (const a of layer.animations) {
    const p = ease('easeOut', a.progress);
    if (a.ref.resourceId === 'anim_fade_in') opacity *= a.progress;
    if (a.ref.resourceId === 'anim_zoom_in') zoom *= 0.3 + 0.7 * p;
    if (a.ref.resourceId === 'anim_fade_out') opacity *= 1 - a.progress;
    if (a.ref.resourceId === 'anim_breathe') zoom *= 1 + 0.04 * (1 - Math.cos(a.progress * Math.PI * 2));
  }
  return { opacity, zoom };
}
