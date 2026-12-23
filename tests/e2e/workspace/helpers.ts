import type { Locator, Page } from '@playwright/test';
import type { Clip, Draft } from '@opencut/core';
import type { AppDriver } from '../../support/app.ts';

export const inspector = (page: Page): Locator => page.getByRole('region', { name: '属性面板' });
export const tab = (page: Page, name: string) => inspector(page).getByRole('tab', { name, exact: true }).click();
export const clipOf = (draft: Draft, id: string): Clip => [...draft.tracks, ...Object.values(draft.compounds).flatMap((c) => c.tracks)].flatMap((t) => t.clips).find((c) => c.id === id)!;
export const clip = async <T extends Clip['type']>(app: AppDriver, id: string): Promise<Extract<Clip, { type: T }>> => clipOf(await app.draft(), id) as Extract<Clip, { type: T }>;
/** 选中片段并切回时间线监看，走正式的选择函数 */
export const select = (app: AppDriver, ...ids: string[]) => app.page.evaluate((list) => {
  const { editor } = window.opencut.stores, s = editor.getState();
  editor.setState({ selectedClipIds: list, selectedTransition: null, selectedKeyframes: [], monitor: s.monitor.kind === 'timeline' ? s.monitor : { kind: 'timeline' } });
}, ids);
export const steps = (page: Page): Promise<number> => page.evaluate(() => window.opencut.editor.history.position);

/** 画布归一化坐标 → 页面坐标 */
export async function canvasPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const b = (await page.getByTestId('preview-canvas').boundingBox())!;
  return { x: b.x + b.width * x, y: b.y + b.height * y };
}
export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, options: { shift?: boolean; hold?: () => Promise<void> } = {}): Promise<void> {
  if (options.shift) await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
  // 等预览的下一帧
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await options.hold?.();
  await page.mouse.up();
  if (options.shift) await page.keyboard.up('Shift');
}
export const center = async (l: Locator): Promise<{ x: number; y: number }> => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
export const dragBy = async (l: Locator, dx: number, dy: number, options: Parameters<typeof drag>[3] = {}): Promise<void> => { const c = await center(l); await drag(l.page(), c, { x: c.x + dx, y: c.y + dy }, options); };
/** 拖动滑杆到 0..1 的位置 */
export async function slide(l: Locator, ratio: number): Promise<void> {
  await l.scrollIntoViewIfNeeded();
  const b = (await l.boundingBox())!, y = b.y + b.height / 2;
  await drag(l.page(), { x: b.x + b.width / 2, y }, { x: b.x + b.width * ratio, y });
}
