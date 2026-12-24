import type { Page } from '@playwright/test';
import { DraftEditor, catalog, createDraft, type Clip, type CommandInput, type CommandName, type CommandResult, type Draft } from '@opencut/core';

export type Rgba = [number, number, number, number];
/** 一帧渲染结果 */
export interface Shot { width: number; height: number; ready: boolean; /** 归一化坐标取色 */ at(x: number, y: number): Rgba; pixels: Uint8Array }

/**
 * 素材用名字描述内容，由页面里的假取帧器画出来，因此断言有准确的真值：
 * solid:#rrggbb 纯色；quad 四象限（红绿/蓝黄）；ramp 横向灰阶；hues 横向色相环；green 不均匀绿幕前的肤色方块；half 左半不透明红、右半透明；
 * photo 细节丰富的渐变；edge 左黑右白。可加 @90 等表示带旋转元数据。
 */
export class Stage {
  readonly editor = new DraftEditor(createDraft({ id: 'stage', name: '渲染测试' }));
  private readonly page: Page;
  constructor(page: Page, canvas: { width: number; height: number } = { width: 320, height: 180 }) {
    this.page = page;
    this.run('set_canvas', { ratio: 'custom', ...canvas });
  }
  run<N extends CommandName>(name: N, params: CommandInput<N>): CommandResult<N> {
    const r = this.editor.dispatch(name, params);
    if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
    return r.result;
  }
  get draft(): Draft { return this.editor.draft; }
  asset(name: string, width = 320, height = 180): string {
    return this.run('add_asset', { type: name.endsWith('.cube') ? 'lut' : 'image', name, source: { kind: 'file', key: name }, width, height }).assetId;
  }
  /** 主轨末尾加一段图片 */
  clip(name: string, options: { width?: number; height?: number; durationMs?: number } = {}): string {
    return this.run('add_clip', { assetId: this.asset(name, options.width, options.height), durationMs: options.durationMs ?? 2000 }).clipId;
  }
  /** 叠在上方的一段图片 */
  over(name: string, options: { width?: number; height?: number; durationMs?: number } = {}): string {
    return this.run('add_clip', { assetId: this.asset(name, options.width, options.height), durationMs: options.durationMs ?? 2000, trackId: 'new', atMs: 0 }).clipId;
  }
  set(clipId: string, properties: Record<string, number | string | boolean>): void { this.run('set_properties', { clipIds: [clipId], properties }); }
  find(clipId: string): Clip { return this.draft.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId)!; }
  async shot(timeMs = 500, options: ShotOptions = {}): Promise<Shot> { return (await this.shots([timeMs], options))[0]!; }
  async shots(times: number[], options: ShotOptions = {}): Promise<Shot[]> { return shoot(this.page, times.map((timeMs) => ({ draft: this.draft, timeMs })), options); }
}
export interface ShotOptions { width?: number; height?: number; bypassLooks?: boolean; hidden?: string[]; /** 抠像遮罩：椭圆主体 */ matte?: boolean; now?: boolean; files?: Record<string, string>; sequenceId?: string }

/** 在页面中用真实引擎渲染一组画面 */
export async function shoot(page: Page, jobs: { draft: Draft; timeMs: number }[], options: ShotOptions = {}): Promise<Shot[]> {
  const width = options.width ?? jobs[0]!.draft.canvas.width, height = options.height ?? jobs[0]!.draft.canvas.height;
  // 草稿往往相同，只传一次
  const drafts = [...new Set(jobs.map((j) => j.draft))], list = jobs.map((j) => ({ draft: drafts.indexOf(j.draft), timeMs: j.timeMs }));
  const resources = catalog.search({ kind: ['filter', 'effect', 'transition', 'animation', 'mask'] });
  const raw = await page.evaluate(async ({ drafts, list, options, width, height, resources }) => {
    const w = window as unknown as { stage?: Stage_ };
    interface Stage_ { canvas: OffscreenCanvas; renderer: ReturnType<ReturnType<typeof window.opencut.services>['render']['createRenderer']>; matte: boolean; files: Record<string, string> }
    if (!w.stage) {
      const images = new Map<string, OffscreenCanvas>();
      const draw = (name: string, W: number, H: number) => {
        const id = `${name}|${W}x${H}`, done = images.get(id);
        if (done) return done;
        const c = new OffscreenCanvas(W, H), g = c.getContext('2d')!, kind = name.split(/[:@]/)[0]!;
        const rect = (color: string, x: number, y: number, a: number, b: number) => { g.fillStyle = color; g.fillRect(Math.round(x * W), Math.round(y * H), Math.round(a * W), Math.round(b * H)); };
        if (kind === 'solid') rect(name.slice(6, 13), 0, 0, 1, 1);
        if (kind === 'quad') { rect('#ff0000', 0, 0, 0.5, 0.5); rect('#00ff00', 0.5, 0, 0.5, 0.5); rect('#0000ff', 0, 0.5, 0.5, 0.5); rect('#ffff00', 0.5, 0.5, 0.5, 0.5); }
        if (kind === 'ramp') for (let x = 0; x < W; x++) { const v = Math.round((x / (W - 1)) * 255); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, 0, 1, H); }
        if (kind === 'hues') for (let x = 0; x < W; x++) { g.fillStyle = `hsl(${(x / W) * 360} 70% 50%)`; g.fillRect(x, 0, 1, H); }
        if (kind === 'edge') { rect('#000000', 0, 0, 0.5, 1); rect('#ffffff', 0.5, 0, 0.5, 1); }
        if (kind === 'half') rect('#ff0000', 0, 0, 0.5, 1);
        if (kind === 'green') { const s = g.createLinearGradient(0, 0, W, H); s.addColorStop(0, '#00d040'); s.addColorStop(1, '#0a7a2a'); g.fillStyle = s; g.fillRect(0, 0, W, H); rect('#d9a07c', 0.3, 0.3, 0.4, 0.7); rect('#ffffff', 0.45, 0.45, 0.1, 0.1); rect('#202020', 0.3, 0.8, 0.4, 0.2); }
        if (kind === 'photo') {
          const s = g.createLinearGradient(0, 0, 0, H); s.addColorStop(0, '#2f6fc0'); s.addColorStop(0.55, '#f3d2a4'); s.addColorStop(0.56, '#3d7a3a'); s.addColorStop(1, '#16321a'); g.fillStyle = s; g.fillRect(0, 0, W, H);
          g.fillStyle = '#e8452c'; g.beginPath(); g.arc(W * 0.35, H * 0.35, H * 0.2, 0, 7); g.fill(); g.fillStyle = '#fff6d8'; g.beginPath(); g.arc(W * 0.75, H * 0.25, H * 0.09, 0, 7); g.fill();
          for (let i = 0; i < 40; i++) { g.fillStyle = `hsl(${i * 47} 60% ${30 + (i % 5) * 12}%)`; g.fillRect(((i * 0.137) % 1) * W, (0.6 + ((i * 0.071) % 0.36)) * H, W * 0.03, H * 0.03); }
        }
        images.set(id, c);
        return c;
      };
      const frame = (r: { asset: { id: string; name: string; width: number; height: number } }) => {
        const rotation = Number(r.asset.name.split('@')[1] ?? 0) as 0 | 90 | 180 | 270, { width: W, height: H } = r.asset, turned = rotation % 180 !== 0;
        return { source: draw(r.asset.name, turned ? H : W, turned ? W : H), width: W, height: H, rotation, key: r.asset.name };
      };
      const oval = new OffscreenCanvas(160, 90), g = oval.getContext('2d')!;
      g.fillStyle = '#000'; g.fillRect(0, 0, 160, 90); g.fillStyle = '#fff'; g.beginPath(); g.ellipse(80, 45, 40, 30, 0, 0, 7); g.fill();
      const byId = new Map(resources.map((r) => [r.id, r]));
      const files: Record<string, string> = {}, canvas = new OffscreenCanvas(width, height), matte = { source: oval, width: 320, height: 180, rotation: 0 as const, key: 'oval' };
      const { render, content } = window.opencut.services();
      const stage: Stage_ = { canvas, matte: false, files, renderer: null as never };
      stage.renderer = render.createRenderer(canvas, {
        frames: { getFrame: async (r) => frame(r as never), peekFrame: (r) => frame(r as never), retain() {}, dispose() {} },
        content, mattes: { getMatte: async () => (stage.matte ? matte : null), peekMatte: () => (stage.matte ? matte : null) }, faces: { getFaces: async () => [], peekFaces: () => [] },
        files: { get: async (a: { source: { kind: string; key?: string } }) => (a.source.key && files[a.source.key] ? new Blob([files[a.source.key]!]) : null) } as never,
        catalog: { get: (id: string) => byId.get(id), getOf: (kind: string, id: string) => (byId.get(id)?.kind === kind ? byId.get(id) : undefined) } as never,
      });
      w.stage = stage;
    }
    const { stage } = w; stage.matte = Boolean(options.matte); Object.assign(stage.files, options.files);
    stage.renderer.resize(width, height);
    const reader = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!, out: { ready: boolean; data: string }[] = [];
    for (const { draft, timeMs } of list) {
      const o = { ...(options.bypassLooks ? { bypassLooks: true } : {}), ...(options.hidden ? { hiddenClipIds: new Set(options.hidden) } : {}) };
      let ready = true;
      if (options.now) ready = stage.renderer.renderNow(drafts[draft]!, options.sequenceId ?? 'root', timeMs, o); else await stage.renderer.render(drafts[draft]!, options.sequenceId ?? 'root', timeMs, o);
      reader.clearRect(0, 0, width, height); reader.drawImage(stage.canvas, 0, 0);
      const { data } = reader.getImageData(0, 0, width, height);
      let s = ''; for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      out.push({ ready, data: btoa(s) });
    }
    return out;
  }, { drafts, list, options, width, height, resources: resources as { id: string; kind: string }[] });
  return raw.map(({ ready, data }) => {
    const pixels = new Uint8Array(Buffer.from(data, 'base64'));
    return { width, height, ready, pixels, at: (x, y) => { const i = (Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))) * 4; return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!]; } };
  });
}
/** 相差最多的一个像素差多少（0..255）。1 级以内是取整误差，肉眼无法分辨 */
export function strongest(a: Shot, b: Shot): number {
  let most = 0;
  for (let i = 0; i < a.pixels.length; i++) most = Math.max(most, Math.abs(a.pixels[i]! - b.pixels[i]!));
  return most;
}
/** 两幅画面的平均色差（0..255） */
export function difference(a: Shot, b: Shot): number {
  let sum = 0;
  for (let i = 0; i < a.pixels.length; i++) if (i % 4 !== 3) sum += Math.abs(a.pixels[i]! - b.pixels[i]!);
  return sum / (a.pixels.length * 0.75);
}
