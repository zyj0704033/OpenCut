import { catalog } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { Stage, difference } from './stage.ts';

test('长时间渲染不泄漏显存；上下文丢失后自动恢复', async ({ page }) => {
  test.setTimeout(480_000);
  // 统计存活的显存对象
  await page.addInitScript(() => {
    const live = { texture: 0, framebuffer: 0 }, P = WebGL2RenderingContext.prototype;
    for (const [make, drop, kind] of [['createTexture', 'deleteTexture', 'texture'], ['createFramebuffer', 'deleteFramebuffer', 'framebuffer']] as const) {
      const a = P[make] as () => unknown, b = P[drop] as (x: unknown) => void;
      Object.assign(P, { [make](this: unknown) { live[kind]++; return a.call(this); }, [drop](this: unknown, x: unknown) { if (x) live[kind]--; b.call(this, x); } });
    }
    Object.assign(window, { live });
  });
  await page.goto('/'); await page.waitForFunction(() => Boolean(window.opencut));
  const s = new Stage(page, { width: 160, height: 90 }), a = s.clip('photo', { durationMs: 20000 }); s.clip('hues', { durationMs: 2000 });
  s.run('set_color', { clipIds: [a], basic: { clarity: 40, contrast: 20 } }); s.run('set_filter', { clipIds: [a], resourceId: 'filter_romance' }); s.run('add_effect', { clipIds: [a], resourceId: 'effect_bloom' });
  s.run('add_transition', { clipIds: [a], resourceId: 'transition_blur', durationMs: 1000 });
  const b = s.over('quad', { durationMs: 20000 }); s.set(b, { blendMode: 'overlay' });
  // 尺寸不断变化的片段最容易让目标池膨胀
  s.run('add_keyframes', { clipId: b, keyframes: [{ path: 'transform.scale', timeMs: 0, value: 0.2 }, { path: 'transform.scale', timeMs: 19000, value: 1.5 }] }); s.run('add_effect', { clipIds: [b], resourceId: 'effect_wave' });
  const live = () => page.evaluate(() => ({ ...(window as unknown as { live: { texture: number; framebuffer: number } }).live }));
  const times = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i * 67);
  await s.shots(times(0, 90)); const early = await live();
  await s.shots(times(6030, 90)); await s.shots(times(19400, 20)); const late = await live();
  expect(late.texture, JSON.stringify({ early, late })).toBeLessThan(early.texture + 25); expect(late.framebuffer).toBeLessThan(early.framebuffer + 25); expect(late.texture).toBeLessThan(90);

  const before = await s.shot(700);
  await page.evaluate(async () => {
    const { stage } = window as unknown as { stage: { canvas: OffscreenCanvas; renderer: { onRestored(l: () => void): () => void } } }, lose = stage.canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const back = new Promise<void>((r) => { stage.renderer.onRestored(r); });
    lose.loseContext(); await new Promise((r) => setTimeout(r, 100)); setTimeout(() => lose.restoreContext(), 300);
    Object.assign(window, { back });
  });
  // 丢失期间发起的精确渲染会等到恢复后完成
  expect(difference(await s.shot(700), before)).toBeLessThan(0.02);
  await page.evaluate(() => (window as unknown as { back: Promise<void> }).back);
  // 释放后归零
  await page.evaluate(() => (window as unknown as { stage: { renderer: { dispose(): void } } }).stage.renderer.dispose());
});

test('实时渲染与精确渲染画面相同，素材未就绪时如实返回', async ({ page, app }) => {
  await page.goto('/'); await page.waitForFunction(() => Boolean(window.opencut));
  const s = new Stage(page), c = s.clip('photo'); s.run('add_effect', { clipIds: [c], resourceId: 'effect_vhs' });
  const exact = await s.shot(800), now = await s.shot(800, { now: true });
  expect(now.ready).toBe(true); expect(difference(exact, now)).toBe(0);
  s.run('set_cutout', { clipIds: [c], cutout: { target: 'person', invert: false, feather: 0, expand: 0, outline: null } });
  expect((await s.shot(800, { now: true })).ready, '遮罩还没有').toBe(false);
  expect(app.errors).toEqual([]);
});

test('资源面板缩略图：全部能画，动态资源随进度变化', async ({ page }) => {
  test.setTimeout(480_000);
  await page.goto('/'); await page.waitForFunction(() => Boolean(window.opencut));
  const list = [...catalog.list('filter'), ...catalog.list('effect'), ...catalog.list('transition'), ...catalog.list('mask'), ...catalog.list('animation').filter((a) => a.target === 'picture')];
  const result = await page.evaluate(async (ids) => {
    const { render } = window.opencut.services(), draw = async (id: string, p: number) => {
      const c = document.createElement('canvas'); c.width = c.height = 48;
      const g = c.getContext('2d', { willReadFrequently: true })!, known = render.drawPreview(id, {}, c, p);
      // 首次使用的着色器在后台编译，画布先保持空白
      for (let i = 0; i < 600 && known; i++) { const d = g.getImageData(0, 0, 48, 48).data; if (d[3]) return [...d]; await new Promise((r) => setTimeout(r, 20)); }
      return null;
    };
    const out: { id: string; drawn: boolean; moves: boolean }[] = [];
    for (const id of ids) { const views = [await draw(id, 0.15), await draw(id, 0.3), await draw(id, 0.55)], [a, ...rest] = views; out.push({ id, drawn: views.every(Boolean), moves: rest.some((b) => Boolean(a && b && a.some((v, i) => Math.abs(v - b[i]!) > 12))) }); }
    return { out, unknown: render.drawPreview('nope', {}, document.createElement('canvas'), 0) };
  }, list.map((r) => r.id));
  expect(result.unknown).toBe(false);
  expect(result.out.filter((r) => !r.drawn).map((r) => r.id)).toEqual([]);
  const animated = new Set(list.filter((r) => r.kind === 'transition' || r.kind === 'animation' || (r.kind === 'effect' && r.params?.some((p) => p.key === 'speed'))).map((r) => r.id));
  expect(result.out.filter((r) => animated.has(r.id) && !r.moves).map((r) => r.id)).toEqual([]);
});

test('真实素材：导入 LUT、绿幕与旋转视频，在播放器中正确显示', async ({ app, page }, info) => {
  test.setTimeout(480_000);
  await app.newProject({ ratio: '16:9' });
  const [photo, green, rotated, lut] = await app.importFixtures('photo.jpg', 'greenscreen.mp4', 'rotated.mp4', 'warm.cube');
  const [base] = await app.run({ name: 'add_clip', params: { assetId: photo, durationMs: 4000 } }), baseId = base!.clipId as string;
  await app.seek(500); const plain = await app.pixel(0.17, 0.5);
  await app.run({ name: 'set_color', params: { clipIds: [baseId], lut: { assetId: lut, intensity: 1 } } });
  await expect.poll(async () => { return (await app.pixel(0.17, 0.5))[0] - plain[0]; }, { message: 'LUT 使画面变暖' }).toBeGreaterThan(5);
  const beforeKey = await app.pixel(0.03, 0.5);
  const [over] = await app.run({ name: 'add_clip', params: { assetId: green, trackId: 'new', atMs: 0 } }), overId = over!.clipId as string;
  await app.seek(500); const covered = await app.pixel(0.03, 0.5); expect(covered[1]).toBeGreaterThan(covered[0] + 60);
  await app.run({ name: 'set_chroma_key', params: { clipIds: [overId], chromaKey: { color: '#00ff00', similarity: 0.4, smoothness: 0.1, spill: 0.5 } } });
  await app.seek(500); const keyed = await app.pixel(0.03, 0.5); keyed.forEach((v, i) => expect(Math.abs(v - beforeKey[i]!)).toBeLessThan(8));
  await app.run({ name: 'add_effect_clip', params: { resourceId: 'effect_snow', atMs: 0, durationMs: 4000 } }, { name: 'set_mask', params: { clipIds: [baseId], mask: { resourceId: 'mask_heart', width: 0.9, height: 0.9 } } });
  await app.seek(700); await app.screenshot(info.outputPath('editor.png'));
  await app.run({ name: 'delete_clips', params: { clipIds: [overId] } }, { name: 'add_clip', params: { assetId: rotated, trackId: 'new', atMs: 0 } });
  await app.seek(1000); expect(await app.frameNumber({ x: (1 - 9 / 16 / (16 / 9)) / 2, y: 0, width: 9 / 16 / (16 / 9), height: 1 }), '竖屏旋转视频的条码在底部').toBeGreaterThan(20);
});
