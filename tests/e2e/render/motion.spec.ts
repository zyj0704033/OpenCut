import { decodeMotion } from '@opencut/core';
import type { Page } from '@playwright/test';
import { CameraEstimator } from '../../../apps/web/src/engine/analysis/lib/camera.ts';
import { toGray, type Pixels } from '../../../apps/web/src/engine/analysis/lib/image.ts';
import { expect, test } from '../../support/app.ts';

/** 预览画布上某些时刻的完整像素 */
async function frames(page: Page, times: number[], width = 480, height = 270): Promise<Pixels[]> {
  const raw = await page.evaluate(async ({ times, width, height }) => {
    const { player } = window.opencut.services().media, g = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!, out: string[] = [];
    for (const t of times) {
      await player.seek(t);
      g.drawImage(document.querySelector<HTMLCanvasElement>('[data-testid="preview-canvas"]')!, 0, 0, width, height);
      const { data } = g.getImageData(0, 0, width, height);
      let s = ''; for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      out.push(btoa(s));
    }
    return out;
  }, { times, width, height });
  return raw.map((d) => ({ data: new Uint8Array(Buffer.from(d, 'base64')), width, height }));
}
/** 逐帧运动中的高频部分（像素，均方根）：相邻两次位移之差，匀速的镜头运动不计入 */
function jitter(list: Pixels[]): number {
  const e = new CameraEstimator();
  for (const f of list) e.push(toGray(f));
  const { steps } = e.finish()!, w = list[0]!.width, h = list[0]!.height, d = steps.slice(2).map((s, i) => { const p = steps[i + 1]!; return ((s.x - p.x) * w) ** 2 + ((s.y - p.y) * h) ** 2; });
  return Math.sqrt(d.reduce((a, b) => a + b, 0) / d.length);
}

test('防抖：抖动大幅降低，不露黑边，不裁过头', async ({ app }) => {
  await app.newProject();
  const [assetId] = await app.importFixtures('shaky.mp4'), [{ clipId }] = await app.run({ name: 'add_clip', params: { assetId } }) as [{ clipId: string }];
  // 底色为洋红：任何露边都会显出来
  await app.run({ name: 'set_background', params: { background: { type: 'color', color: '#ff00ff' } } });
  const step = 1000 / 30, times = Array.from({ length: 36 }, (_, i) => (i + 20) * step), before = jitter(await frames(app.page, times));
  const seen = await app.page.evaluate(async (id) => {
    const progress: number[] = [], asset = window.opencut.draft().assets[id]!, data = await window.opencut.services().media.camera.analyze(asset, { startMs: 0, endMs: asset.durationMs }, { onProgress: (r) => progress.push(r) });
    return { data, progress };
  }, assetId!);
  expect(seen.data).not.toBeNull(); expect(seen.data!.count).toBe(90); expect(seen.data!.cutsMs).toEqual([]);
  expect(seen.progress.at(-1)).toBe(1); expect(seen.progress.every((v, i) => !i || v >= seen.progress[i - 1]!)).toBe(true);
  await app.run({ name: 'save_motion', params: { kind: 'camera', assetId, name: '', ...seen.data } });
  const results: Record<string, number> = { 原片: before };
  for (const strength of [0.3, 0.5, 1]) {
    const [r] = await app.run({ name: 'set_stabilization', params: { clipIds: [clipId], strength } }) as [{ clips: { zoom: number; coverage: number }[] }], { zoom, coverage } = r.clips[0]!;
    expect(coverage).toBeGreaterThan(0.98); expect(zoom).toBeGreaterThan(1); expect(zoom).toBeLessThan(1.4);
    const shots = await frames(app.page, times);
    for (const [i, s] of shots.entries()) {
      let exposed = 0;
      for (let p = 0; p < s.data.length; p += 4) if (s.data[p]! > 170 && s.data[p + 1]! < 70 && s.data[p + 2]! > 170) exposed++;
      expect(exposed, `强度 ${strength} 第 ${i} 帧露边像素`).toBe(0);
    }
    results[`强度 ${strength}（放大 ${zoom}）`] = jitter(shots);
  }
  console.log('抖动（像素/帧，480 宽）', JSON.stringify(results));
  const after = Object.values(results);
  expect(after[1]! / before).toBeLessThan(0.3); expect(after[2]! / before).toBeLessThan(0.2); expect(after[3]! / before).toBeLessThan(0.2);
});

test('目标跟踪：前后双向，遮挡后找回，误差以像素计', async ({ app }) => {
  await app.newProject();
  const [assetId] = await app.importFixtures('target.mp4');
  // 叠加滤镜的帧计数比成片早一帧
  const truth = (n: number) => ({ x: 60 + 5 * (n + 1) + 36, y: 150 + Math.round(50 * Math.sin((n + 1) / 10)) + 28 }), start = 24, at = truth(start);
  const { result, samples } = await app.page.evaluate(async ({ id, at, start }) => {
    const asset = window.opencut.draft().assets[id]!; let samples = 0;
    const result = await window.opencut.services().tracker.track({ asset, atMs: (start * 1000) / 30, box: { x: at.x / 640, y: at.y / 360, width: 72 / 640, height: 56 / 360 }, startMs: 0, endMs: asset.durationMs }, { onSample: () => samples++ });
    return { result, samples };
  }, { id: assetId!, at, start });
  expect(result).not.toBeNull(); expect(samples).toBeGreaterThan(60);
  const { lost, ...data } = result!, path = decodeMotion({ kind: 'object', ...data })!, errors: number[] = [];
  expect(lost).toBeNull(); expect(data.startMs).toBe(0); expect(data.count).toBe(90);
  for (let n = 0; n < 90; n++) {
    const t = truth(n), e = Math.hypot(path[0]![n]! * 640 - t.x, path[1]![n]! * 360 - t.y);
    // 立柱挡住目标的几帧没有画面依据，只要求大致沿着去向
    if (n >= 40 && n <= 61) expect(e, `遮挡中第 ${n} 帧`).toBeLessThan(12); else errors.push(e);
    expect(Math.abs((path[2]![n]! * 640) / 72 - 1), `第 ${n} 帧大小`).toBeLessThan(0.08);
  }
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  console.log('跟踪误差（像素，640 宽）平均', mean.toFixed(2), '最大', Math.max(...errors).toFixed(2));
  expect(mean).toBeLessThan(0.4); expect(Math.max(...errors)).toBeLessThan(1);

  // 取消立即生效
  const cancelled = await app.page.evaluate(async (id) => {
    const abort = new AbortController(), asset = window.opencut.draft().assets[id]!, t = performance.now();
    const job = window.opencut.services().tracker.track({ asset, atMs: 0, box: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 }, startMs: 0, endMs: asset.durationMs }, { signal: abort.signal }).then(() => 'done', (e: Error) => e.name);
    setTimeout(() => abort.abort(), 100);
    return { name: await job, ms: performance.now() - t };
  }, assetId!);
  expect(cancelled.name).toBe('AbortError'); expect(cancelled.ms).toBeLessThan(4000);
});
