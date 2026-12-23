import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import type { CommandCall, Draft, RawCall } from '@opencut/core';
import type {} from '../../apps/web/src/app/automation.ts';

export const fixturesDir = join(import.meta.dirname, '../fixtures/media');
export const fixture = (name: string): string => join(fixturesDir, name);
export interface FixtureInfo { durationMs: number; width: number; height: number; fps: number; frames: number; videoCodec: string | null; audioCodec: string | null }
export const manifest = (): Record<string, FixtureInfo> => JSON.parse(readFileSync(fixture('manifest.json'), 'utf8')) as Record<string, FixtureInfo>;

export type Rgb = [number, number, number];

/** 应用操作封装：能走界面的走界面，准备数据用 window.opencut */
export class AppDriver {
  readonly page: Page;
  /** 测试期间出现的控制台错误与未捕获异常，用例结束时必须为空 */
  readonly errors: string[] = [];
  constructor(page: Page) {
    this.page = page;
    page.on('console', (m) => { if (m.type() === 'error') this.errors.push(m.text()); });
    page.on('pageerror', (e) => this.errors.push(e.stack ?? e.message));
  }
  /** 打开应用并进入一个新草稿 */
  async newProject(options: { name?: string; ratio?: Draft['canvas']['ratio'] } = {}): Promise<void> {
    await this.page.goto('/');
    await this.page.waitForFunction(() => window.opencut?.stores.app.getState().view !== 'loading' && Boolean(window.opencut));
    await this.page.evaluate((o) => window.opencut.createProject(o), options);
    await this.page.getByTestId('preview-canvas').waitFor();
  }
  /** 导入测试素材，返回素材 ID */
  async importFixtures(...names: string[]): Promise<string[]> {
    const types: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', cube: '' };
    // 经由真实的文件输入框传入，内容不必在进程间编码搬运
    const handle = await this.page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; return i; });
    await handle.setInputFiles(names.map(fixture));
    const ids = await handle.evaluate((input, map) => window.opencut.importFiles([...input.files!].map((f) => new File([f], f.name, { type: f.type || map[f.name.split('.').pop()!] || '' }))), types);
    expect(ids, `导入 ${names.join(', ')}`).toHaveLength(names.length);
    return ids;
  }
  /** 执行命令，失败即断言失败；返回每条命令的结果 */
  async run(...calls: (CommandCall | RawCall)[]): Promise<Record<string, any>[]> {
    const r = await this.page.evaluate((c) => { const x = window.opencut.run(c, { origin: 'user' }); return x.ok ? { ok: true as const, results: x.results } : { ok: false as const, error: JSON.stringify(x.error) }; }, calls as RawCall[]);
    if (!r.ok) throw new Error(`命令失败: ${r.error}`);
    return r.results as Record<string, any>[];
  }
  draft(): Promise<Draft> { return this.page.evaluate(() => JSON.parse(JSON.stringify(window.opencut.draft())) as never); }
  /** 定位并等画面更新 */
  async seek(ms: number): Promise<void> { await this.page.evaluate((t) => window.opencut.services().media.player.seek(t), ms); }
  /** 预览画面某点颜色，坐标为画布归一化 0..1 */
  async pixel(x: number, y: number): Promise<Rgb> {
    const hex = await this.page.evaluate(([px, py]) => window.opencut.services().media.player.pickColor(px!, py!), [x, y]);
    return [1, 3, 5].map((i) => parseInt(hex!.slice(i, i + 2), 16)) as Rgb;
  }
  /** 从画面底部条码读出素材帧号（测试视频铺满画布时，也可给出其在画布上的归一化区域） */
  async frameNumber(area = { x: 0, y: 0, width: 1, height: 1 }): Promise<number> {
    let n = 0;
    for (let k = 0; k < 12; k++) if ((await this.pixel(area.x + area.width * ((k + 0.5) / 12), area.y + area.height * 0.95))[1] > 128) n |= 1 << k;
    return n;
  }
  async screenshot(path: string): Promise<void> { await this.page.screenshot({ path }); }
}

export const test = base.extend<{ app: AppDriver }>({
  app: async ({ page }, use) => {
    const app = new AppDriver(page);
    await use(app);
    expect(app.errors, '控制台不应有错误').toEqual([]);
  },
});
export { expect };

/** 颜色近似比较 */
export function expectColor(actual: Rgb, expected: Rgb, tolerance = 24): void {
  expect(actual.every((v, i) => Math.abs(v - expected[i]!) <= tolerance), `颜色 ${actual} 应接近 ${expected}`).toBe(true);
}
