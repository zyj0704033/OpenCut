import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';

const state = () => { const { timeMs, playing, durationMs, buffering } = window.opencut.stores.playback.getState(); return { timeMs, playing, durationMs, buffering }; };

/** 软件渲染很慢，缩小预览画布，让播放循环能正常运转 */
const shrink = () => window.opencut.services().media.player.setViewport({ width: 160, height: 90 });

test('播放、暂停、定位、循环、播放中编辑', async ({ app, page }) => {
  test.setTimeout(300_000);
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4');
  const [clip] = await app.run(call('add_clip', { assetId: asset! }));
  await page.evaluate(shrink);
  await app.seek(500);
  // 播放速度以音频时钟为准，与真实时间一致；画面跟随时间推进
  const run = await page.evaluate(async () => {
    const { player } = window.opencut.services().media, store = window.opencut.stores.playback;
    player.play();
    while (store.getState().timeMs <= 520) await new Promise((r) => setTimeout(r, 10));
    const t0 = performance.now(), from = store.getState().timeMs;
    let level = 0;
    while ((level < 0.05 || store.getState().timeMs < from + 1500) && performance.now() - t0 < 30_000) { await new Promise((r) => setTimeout(r, 10)); level = Math.max(level, player.getLevels().left); }
    const elapsed = performance.now() - t0, moved = store.getState().timeMs - from;
    player.pause();
    return { elapsed, moved, level };
  });
  // 忙碌的测试机可能停下等待解码，时间只会偏少、不会偏多
  expect(run.moved).toBeLessThan(run.elapsed + 600);
  expect(run.moved).toBeGreaterThanOrEqual(1500);
  expect(run.level, '整秒的提示音').toBeGreaterThan(0.05);
  const paused = await page.evaluate(state);
  expect(paused).toMatchObject({ playing: false, buffering: false });
  await expect.poll(() => app.frameNumber(), { timeout: 60_000 }).toBe(Math.floor((paused.timeMs + 0.5) * 0.03));

  // 播放中定位：接着播放
  await page.evaluate(() => window.opencut.services().media.player.play());
  await expect.poll(() => page.evaluate(() => window.opencut.stores.playback.getState().timeMs), { timeout: 30_000 }).toBeGreaterThan(paused.timeMs + 60);
  await page.evaluate(() => window.opencut.services().media.player.seek(30_000));
  await expect.poll(async () => { const s = await page.evaluate(state); return s.playing && s.timeMs > 30_050; }, { timeout: 30_000 }).toBe(true);

  // 播放中静音：声音随即消失，播放不中断
  await app.run(call('set_properties', { clipIds: [clip!.clipId as string], properties: { 'audio.muted': true } }));
  const quiet = await page.evaluate(async () => {
    const { player } = window.opencut.services().media, store = window.opencut.stores.playback;
    await new Promise((r) => setTimeout(r, 1000));
    const from = store.getState().timeMs;
    let level = 0;
    while (store.getState().timeMs < from + 2200) { await new Promise((r) => setTimeout(r, 10)); level = Math.max(level, player.getLevels().left); }
    return { level, playing: store.getState().playing };
  });
  expect(quiet).toEqual({ level: 0, playing: true });

  // 播到结尾停下；循环开启时回到开头继续
  await page.evaluate(() => window.opencut.services().media.player.seek(59_700));
  await expect.poll(() => page.evaluate(state), { timeout: 40_000 }).toMatchObject({ playing: false, timeMs: 60_000 });
  await page.evaluate(async () => { window.opencut.stores.playback.setState({ loop: true }); await window.opencut.services().media.player.seek(59_700); window.opencut.services().media.player.play(); });
  await expect.poll(async () => { const s = await page.evaluate(state); return s.playing && s.timeMs > 0 && s.timeMs < 30_000; }, { timeout: 40_000 }).toBe(true);
  await page.evaluate(() => window.opencut.services().media.player.pause());

  // 单帧步进
  await app.seek(1000);
  await page.evaluate(() => window.opencut.services().media.player.step(-1));
  await expect.poll(() => app.frameNumber(), { timeout: 60_000 }).toBe(29);
  await page.evaluate(() => window.opencut.services().media.player.step(3));
  await expect.poll(() => app.frameNumber(), { timeout: 60_000 }).toBe(32);
});

test('连续快速拖动后停在正确的帧；监看素材不影响时间线', async ({ app, page }) => {
  test.setTimeout(180_000);
  await app.newProject();
  const [counter, long] = await app.importFixtures('counter.mov', 'long-gop.mp4');
  await app.run(call('add_clip', { assetId: long! }));
  await page.evaluate(shrink);
  await page.evaluate(async () => { const { player } = window.opencut.services().media; for (let i = 0; i < 40; i++) { void player.seek(i * 1400); await new Promise((r) => setTimeout(r, 12)); } await player.seek(43210); });
  expect(await app.frameNumber()).toBe(1296);
  await page.evaluate((assetId) => window.opencut.stores.editor.setState({ monitor: { kind: 'asset', assetId } }), counter!);
  await app.seek(1000);
  expect((await page.evaluate(state)).durationMs).toBe(4000);
  expect(await app.frameNumber()).toBe(30);
  await page.evaluate(() => window.opencut.stores.editor.setState({ monitor: { kind: 'timeline' } }));
  await app.seek(20000);
  expect(await app.frameNumber()).toBe(600);
});
