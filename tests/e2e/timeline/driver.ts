import type { Clip, Draft, Track } from '@opencut/core';
import { call } from '@opencut/core';
import type { Page } from '@playwright/test';
import type { AppDriver } from '../../support/app.ts';

/** 时间线操作封装：全部用真实鼠标键盘事件，坐标由时间和片段换算 */
export class TimelineDriver {
  readonly app: AppDriver;
  readonly page: Page;
  constructor(app: AppDriver) { this.app = app; this.page = app.page; }

  async px(): Promise<number> { return this.page.evaluate(() => window.opencut.stores.ui.getState().pxPerSecond / 1000); }
  setZoom(pxPerSecond: number): Promise<void> { return this.page.evaluate((v) => window.opencut.stores.ui.getState().set({ pxPerSecond: v }), pxPerSecond); }
  /** 某时刻在屏幕上的横坐标 */
  async x(ms: number): Promise<number> {
    const lane = (await this.page.locator('[data-main] [data-track]').boundingBox())!;
    return lane.x + 16 + ms * await this.px();
  }
  /** 某轨道中线的纵坐标 */
  async y(trackId: string): Promise<number> { const b = (await this.page.locator(`[data-track="${trackId}"]`).boundingBox())!; return b.y + b.height / 2; }
  async tracksBox() { const main = this.page.locator('[data-testid=timeline] [data-track]'), first = (await main.first().boundingBox())!, last = (await main.last().boundingBox())!; return { top: first.y, bottom: last.y + last.height }; }

  async clip(id: string): Promise<Clip & { trackId: string }> {
    for (const t of (await this.app.draft()).tracks) { const c = t.clips.find((x) => x.id === id); if (c) return { ...c, trackId: t.id }; }
    throw new Error(`片段 ${id} 不存在`);
  }
  async tracks(): Promise<Track[]> { return (await this.app.draft()).tracks; }
  async main(): Promise<Track> { return (await this.tracks()).find((t) => t.main)!; }
  async order(): Promise<string[]> { return (await this.main()).clips.map((c) => c.id); }
  steps(): Promise<number> { return this.page.evaluate(() => window.opencut.editor.history.position); }
  /** 预览中的草稿（界面正在显示的） */
  shown(): Promise<Draft> { return this.page.evaluate(() => JSON.parse(JSON.stringify(window.opencut.stores.editor.getState().draft)) as never); }
  selected(): Promise<string[]> { return this.page.evaluate(() => window.opencut.stores.editor.getState().selectedClipIds); }
  time(): Promise<number> { return this.page.evaluate(() => window.opencut.stores.playback.getState().timeMs); }

  async drag(from: { x: number; y: number }, to: { x: number; y: number }, options: { steps?: number; hold?: () => Promise<void> } = {}): Promise<void> {
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    await this.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: options.steps ?? 4 });
    await this.page.mouse.move(to.x, to.y, { steps: options.steps ?? 4 });
    await this.settle();
    await options.hold?.();
    await this.page.mouse.up();
    await this.settle();
  }
  /** 等两帧，让按帧合并的更新落地 */
  settle(): Promise<void> { return this.page.evaluate(() => new Promise<void>((r) => { requestAnimationFrame(() => requestAnimationFrame(() => r())); })); }
  /** 片段内某比例处的屏幕坐标 */
  async at(id: string, fx = 0.5, fy = 0.5): Promise<{ x: number; y: number }> {
    const b = (await this.page.locator(`[data-clip="${id}"]`).boundingBox())!;
    return { x: b.x + b.width * fx, y: b.y + b.height * fy };
  }
  async add(...calls: Parameters<AppDriver['run']>): Promise<string[]> { return (await this.app.run(...calls)).map((r) => r.clipId as string); }
  /** 停止主预览的绘制。测试机没有显卡，预览每帧要几百毫秒；只验证时间线行为的用例不需要它 */
  detachPreview(): Promise<void> { return this.page.evaluate(() => window.opencut.services().media.player.attach(null)); }
  /** 主轨三段图片 + 一段文字，不依赖视频解码，加载快 */
  async basic(): Promise<{ a: string; b: string; c: string; text: string; photo: string }> {
    await this.detachPreview();
    const [photo] = await this.app.importFixtures('photo.jpg');
    const [a, b, c, text] = await this.add(call('add_clip', { assetId: photo!, durationMs: 2000 }), call('add_clip', { assetId: photo!, durationMs: 3000 }), call('add_clip', { assetId: photo!, durationMs: 1500 }), call('add_text', { content: '标题', atMs: 500, durationMs: 1000 }));
    await this.page.locator(`[data-clip="${text}"]`).waitFor();
    return { a: a!, b: b!, c: c!, text: text!, photo: photo! };
  }
}
