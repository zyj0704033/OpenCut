import { readFileSync } from 'node:fs';
import { BASIC_ADJUSTMENTS, CurvesSchema, HslSchema, WheelsSchema, catalog } from '@opencut/core';
import { expect, fixture, test } from '../../support/app.ts';
import { Stage, difference, strongest, shoot, type Shot } from './stage.ts';

const luma = (c: ArrayLike<number>) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const chroma = (c: ArrayLike<number>) => Math.max(c[0]!, c[1]!, c[2]!) - Math.min(c[0]!, c[1]!, c[2]!);
const opaque = (s: Shot) => { for (let i = 3; i < s.pixels.length; i += 4) if (s.pixels[i] !== 255) return false; return true; };

/** 逐个检查上百项资源时用小画布，结论相同而快得多 */
const SMALL = { width: 160, height: 90 };

test.beforeEach(async ({ app }) => { await app.page.goto('/'); await app.page.waitForFunction(() => Boolean(window.opencut)); });

test.setTimeout(240_000);

test('基础调节：各项方向正确，灰阶单调', async ({ page }) => {
  const s = new Stage(page), id = s.clip('ramp'), level = (x: Shot, v: number) => x.at(v, 0.5)[0], plain = await s.shot();
  const basic = async (values: Partial<Record<(typeof BASIC_ADJUSTMENTS)[number], number>>) => { s.run('set_color', { clipIds: [id], basic: { ...Object.fromEntries(BASIC_ADJUSTMENTS.map((k) => [k, 0])), ...values } }); return s.shot(); };
  expect(difference(plain, await basic({})), '全为 0 时画面不变').toBeLessThan(0.02);
  // [项目, 在哪级灰上看, 正值时变亮(1)或变暗(-1)]
  for (const [k, v, sign] of [['brightness', 0.5, 1], ['exposure', 0.4, 1], ['contrast', 0.75, 1], ['contrast', 0.25, -1], ['highlights', 0.75, 1], ['shadows', 0.2, 1], ['whites', 0.85, 1], ['blacks', 0.1, 1], ['fade', 0.02, 1]] as const) {
    const up = await basic({ [k]: 80 }), down = await basic({ [k]: -80 });
    expect((level(up, v) - level(plain, v)) * sign, `${k} +80`).toBeGreaterThan(5);
    if (k !== 'fade') expect((level(down, v) - level(plain, v)) * sign, `${k} -80`).toBeLessThan(-5);
    let fall = 0, cast = 0;
    for (const { pixels: q } of [up, down]) for (let x = 1; x < 320; x++) { fall = Math.max(fall, q[(x - 1) * 4]! - q[x * 4]!); cast = Math.max(cast, Math.abs(q[x * 4]! - q[x * 4 + 2]!)); }
    expect(fall, `${k} 灰阶倒挂`).toBeLessThanOrEqual(1); expect(cast, `${k} 灰阶偏色`).toBeLessThanOrEqual(1);
  }
  // 高光只动亮部，阴影只动暗部
  expect(Math.abs(level(await basic({ highlights: 80 }), 0.12) - level(plain, 0.12))).toBeLessThan(3);
  expect(Math.abs(level(await basic({ shadows: 80 }), 0.9) - level(plain, 0.9))).toBeLessThan(3);
  const warm = (await basic({ temperature: 60 })).at(0.5, 0.5); expect(warm[0] - warm[2]).toBeGreaterThan(30);
  const cold = (await basic({ temperature: -60 })).at(0.5, 0.5); expect(cold[2] - cold[0]).toBeGreaterThan(30);
  const pink = (await basic({ tint: 60 })).at(0.5, 0.5); expect(pink[0] - pink[1]).toBeGreaterThan(8);
  const corner = await basic({ vignette: 80 }); expect(corner.at(0.98, 0.02)[0]).toBeLessThan(plain.at(0.98, 0.02)[0] * 0.7); expect(level(corner, 0.5)).toBeGreaterThan(level(plain, 0.5) - 3);
  const bright = await basic({ vignette: -80 }); expect(bright.at(0.02, 0.02)[0]).toBeGreaterThan(60);
  const [g1, g2] = [await basic({ grain: 80 }), await s.shot(900)]; expect(difference(g1, plain)).toBeGreaterThan(3); expect(difference(g1, g2), '颗粒随时间变化').toBeGreaterThan(2);
  expect(difference(g1, await s.shot(500)), '同一时刻结果固定').toBe(0);
});

test('饱和度、锐化、清晰、HSL、曲线、色轮', async ({ page }) => {
  const s = new Stage(page), id = s.clip('hues'), plain = await s.shot();
  const color = async (p: object) => { s.run('reset_properties', { clipIds: [id], groups: ['color'] }); s.run('set_color', { clipIds: [id], ...p }); return s.shot(); };
  for (const [k, v] of [['saturation', -100], ['saturation', 60], ['vibrance', 80], ['vibrance', -80]] as const) {
    const x = await color({ basic: { [k]: v } }), d = chroma(x.at(0.3, 0.5)) - chroma(plain.at(0.3, 0.5));
    if (v === -100) expect(chroma(x.at(0.3, 0.5))).toBeLessThanOrEqual(1); else expect(Math.sign(d), `${k} ${v}`).toBe(Math.sign(v));
  }
  // HSL 只影响目标色
  const only = await color({ hsl: HslSchema.parse({ blue: { saturation: -100 } }) });
  expect(chroma(only.at(225 / 360, 0.5))).toBeLessThan(25);
  for (const hue of [30, 60, 120, 320]) expect(Math.abs(chroma(only.at(hue / 360, 0.5)) - chroma(plain.at(hue / 360, 0.5))), `色相 ${hue}`).toBeLessThan(6);
  const turned = await color({ hsl: HslSchema.parse({ green: { hue: -100 } }) }), t = turned.at(120 / 360, 0.5); expect(t[0], '绿色向黄色转').toBeGreaterThan(plain.at(120 / 360, 0.5)[0] + 40);
  const dark = await color({ hsl: HslSchema.parse({ red: { lightness: -100 } }) }); expect(luma(dark.at(0.002, 0.5))).toBeLessThan(luma(plain.at(0.002, 0.5)) * 0.6);
  // 曲线
  const line = [{ x: 0, y: 0 }, { x: 1, y: 1 }], inverted = [{ x: 0, y: 1 }, { x: 1, y: 0 }];
  const neg = await color({ curves: CurvesSchema.parse({ luma: inverted }) }); for (const x of [0.1, 0.5, 0.9]) neg.at(x, 0.5).slice(0, 3).forEach((v, i) => expect(Math.abs(v - (255 - plain.at(x, 0.5)[i]!))).toBeLessThan(4));
  const redOnly = await color({ curves: CurvesSchema.parse({ red: [{ x: 0, y: 0.5 }, { x: 1, y: 1 }], green: line }) }), q = redOnly.at(0.5, 0.5); expect(q[0]).toBeGreaterThan(plain.at(0.5, 0.5)[0] + 60); expect(Math.abs(q[1] - plain.at(0.5, 0.5)[1])).toBeLessThan(3);

  const r = new Stage(page), ramp = r.clip('ramp'); r.run('set_color', { clipIds: [ramp], wheels: WheelsSchema.parse({ shadows: { hue: 240, strength: 80 }, highlights: { hue: 30, strength: 80 } }) });
  const w = await r.shot(), lo = w.at(0.12, 0.5), hi = w.at(0.75, 0.5); expect(lo[2] - lo[0], '暗部偏蓝').toBeGreaterThan(15); expect(hi[0] - hi[2], '亮部偏橙').toBeGreaterThan(15);

  // 锐化使边缘过冲，负值使边缘变软；清晰增强局部反差
  const p = new Stage(page), photo = p.clip('photo'), base = await p.shot(), rough = (x: Shot) => { let n = 0; for (let y = 1; y < 179; y++) for (let i = 1; i < 319; i++) n += Math.abs(x.pixels[(y * 320 + i) * 4]! * 2 - x.pixels[(y * 320 + i - 1) * 4]! - x.pixels[(y * 320 + i + 1) * 4]!); return n; };
  for (const [k, up] of [['sharpen', 1.15], ['clarity', 1.02]] as const) {
    p.run('reset_properties', { clipIds: [photo], groups: ['color'] }); p.run('set_color', { clipIds: [photo], basic: { [k]: 80 } }); expect(rough(await p.shot()), k).toBeGreaterThan(rough(base) * up);
    p.run('set_color', { clipIds: [photo], basic: { [k]: -80 } }); expect(rough(await p.shot()), `${k} 负值`).toBeLessThan(rough(base) * 0.99);
  }
});

test('LUT 导入：与查表结果一致，强度可调', async ({ page }) => {
  const text = readFileSync(fixture('warm.cube'), 'utf8'), s = new Stage(page), id = s.clip('hues'), plain = await s.shot(), lut = s.asset('warm.cube', 0, 0);
  const rows = text.split('\n').filter((l) => /^[\d.-]/.test(l)).map((l) => l.trim().split(/\s+/).map(Number)), n = 17;
  const look = (c: number[]) => { const p = c.map((v) => (v / 255) * (n - 1)), out = [0, 0, 0]; for (let k = 0; k < 8; k++) { const i = p.map((v, a) => Math.min(n - 1, Math.floor(v) + ((k >> a) & 1))), w = p.reduce((m, v, a) => m * ((k >> a) & 1 ? v % 1 : 1 - (v % 1)), 1), row = rows[i[0]! + i[1]! * n + i[2]! * n * n]!; row.forEach((v, a) => { out[a]! += v * w; }); } return out.map((v) => Math.min(1, Math.max(0, v)) * 255); };
  for (const intensity of [1, 0.5]) {
    s.run('set_color', { clipIds: [id], lut: { assetId: lut, intensity } });
    const shot = await s.shot(500, { files: { 'warm.cube': text } });
    for (let x = 5; x < 320; x += 21) { const src = [...plain.pixels.slice((90 * 320 + x) * 4, (90 * 320 + x) * 4 + 3)], want = look(src).map((v, i) => src[i]! + (v - src[i]!) * intensity); [0, 1, 2].forEach((c) => expect(Math.abs(shot.pixels[(90 * 320 + x) * 4 + c]! - want[c]!), `x=${x} c=${c}`).toBeLessThan(3)); }
  }
});

test('全部滤镜：片段与滤镜轨一致、强度线性、互不相同', async ({ page }) => {
  test.setTimeout(480_000);
  const plainStage = new Stage(page, SMALL); plainStage.clip('photo'); const plain = await plainStage.shot();
  const jobs = catalog.list('filter').flatMap(({ id }) => [1, 0.5, 0].map((intensity) => { const s = new Stage(page, SMALL), c = s.clip('photo'); s.run('set_filter', { clipIds: [c], resourceId: id, intensity }); return { draft: s.draft, timeMs: 500 }; }));
  const shots = await shoot(page, jobs), full: [string, Shot][] = [], alike: string[] = [];
  catalog.list('filter').forEach(({ id }, i) => {
    const [a, b, c] = shots.slice(i * 3, i * 3 + 3) as [Shot, Shot, Shot];
    expect.soft(difference(a, plain), id).toBeGreaterThan(4); expect.soft(difference(b, plain) / difference(a, plain), `${id} 半强度`).toBeGreaterThan(0.3); expect.soft(difference(b, plain)).toBeLessThan(difference(a, plain)); expect.soft(difference(c, plain), `${id} 强度 0`).toBeLessThan(0.1);
    expect.soft(opaque(a)).toBe(true);
    alike.push(...full.filter(([, x]) => difference(a, x) <= 1.8).map(([other]) => `${id} 与 ${other}`));
    full.push([id, a]);
  });
  expect(alike, '太像的滤镜').toEqual([]);
  const s = new Stage(page, SMALL); s.clip('photo'); s.run('add_filter_clip', { resourceId: 'filter_teal_orange', atMs: 0, durationMs: 2000 });
  expect.soft(difference(await s.shot(), full.find(([id]) => id === 'filter_teal_orange')![1])).toBeLessThan(0.5);
  expect.soft(difference(await s.shot(500, { bypassLooks: true }), plain), '对比原图').toBeLessThan(0.02);
});

test('全部特效：可见、随时间变化、保持不透明、互不相同', async ({ page }) => {
  test.setTimeout(600_000);
  const list = catalog.list('effect'), times = [400, 730, 1100, 1650, 2300], still = new Stage(page, SMALL); still.clip('photo', { durationMs: 3000 }); const plain = await still.shot();
  const jobs = list.flatMap(({ id }) => { const s = new Stage(page, SMALL), c = s.clip('photo', { durationMs: 3000 }); s.run('add_effect', { clipIds: [c], resourceId: id }); return times.map((timeMs) => ({ draft: s.draft, timeMs })); });
  const shots = await shoot(page, jobs), seen: [string, Shot[]][] = [], alike: string[] = [];
  list.forEach((r, i) => {
    const mine = shots.slice(i * times.length, (i + 1) * times.length);
    expect.soft(Math.max(...mine.map((x) => difference(x, plain))), `${r.name} 看不出效果`).toBeGreaterThan(1.2);
    for (const x of mine) expect.soft(opaque(x), `${r.name} 出现透明`).toBe(true);
    if (r.params?.some((p) => p.key === 'speed')) expect.soft(Math.max(...mine.slice(1).map((x) => difference(x, mine[0]!))), `${r.name} 不随时间变化`).toBeGreaterThan(0.08);
    alike.push(...seen.filter(([, other]) => mine.every((x, k) => difference(x, other[k]!) <= 1.2)).map(([name]) => `${r.name} 与 ${name}`));
    seen.push([r.name, mine]);
  });
  expect(alike, '太像的特效').toEqual([]);
  // 特效轨只作用于下方；停用后不生效
  const s = new Stage(page, SMALL), c = s.clip('photo'); s.run('add_effect_clip', { resourceId: 'effect_negative', atMs: 0, durationMs: 2000 }); const top = s.over('solid:#ff0000'); s.set(top, { 'transform.scale': 0.2 });
  s.run('move_track', { trackId: s.draft.tracks.find((t) => t.clips.some((x) => x.id === top))!.id, index: s.draft.tracks.length - 1 });
  const shot = await s.shot(); expect(shot.at(0.5, 0.5).slice(0, 3)).toEqual([255, 0, 0]); expect(Math.abs(shot.at(0.05, 0.05)[0] - (255 - plain.at(0.05, 0.05)[0]))).toBeLessThan(3);
  const { effectIds } = s.run('add_effect', { clipIds: [c], resourceId: 'effect_mosaic' }); const on = await s.shot(); s.run('update_effect', { clipId: c, effectId: effectIds[0]!, enabled: false }); expect.soft(difference(await s.shot(), on)).toBeGreaterThan(0.5);
});

/** 近乎全白的像素占比 */
const glare = (s: Shot) => { let n = 0; for (let i = 0; i < s.pixels.length; i += 4) if (s.pixels[i]! * 0.2126 + s.pixels[i + 1]! * 0.7152 + s.pixels[i + 2]! * 0.0722 > 238) n++; return n / (s.width * s.height); };
test('无效的 LUT 会告诉用户原因：导入时与渲染时', async ({ app, page }) => {
  await app.newProject();
  const bad = await page.evaluate(() => window.opencut.importFiles([new File(['LUT_3D_SIZE 2\n0 0 0\n1 1 1'], '坏的.cube')]));
  expect(bad).toEqual([]);
  await expect(page.getByText('坏的.cube：无效的 LUT：数据不完整：应有 8 行，只有 2 行')).toBeVisible();
  // 已在工程里的 LUT 文件丢了：画面照常，但要说明调色没有生效
  const [photo] = await app.importFixtures('photo.jpg'), [{ clipId }] = await app.run({ name: 'add_clip', params: { assetId: photo } }) as [{ clipId: string }];
  const [{ assetId }] = await app.run({ name: 'add_asset', params: { type: 'lut', name: '电影感.cube', source: { kind: 'file', key: 'missing-lut' } } }) as [{ assetId: string }];
  await app.run({ name: 'set_color', params: { clipIds: [clipId], lut: { assetId } } }); await app.seek(200); await app.seek(400);
  await expect(page.getByText('LUT「电影感.cube」没有生效：文件已丢失，请重新导入')).toHaveCount(1);
});

test('全部转场：首尾与原画面一致，中段两者混合，互不相同', async ({ page }) => {
  test.setTimeout(600_000);
  const list = catalog.list('transition'), pair = (id?: string, params = {}) => { const s = new Stage(page, SMALL), a = s.clip('photo'); s.clip('hues'); if (id) s.run('add_transition', { clipIds: [a], resourceId: id, durationMs: 1000, params }); return s; };
  const cut = pair(), [first, second] = await cut.shots([500, 3000]) as [Shot, Shot];
  // 1500 为起点（进度 0）；2467 为最后一帧（进度约 0.97）
  const jobs = list.flatMap(({ id }) => { const { draft } = pair(id); return [1500, 1700, 1900, 2100, 2300, 2467, 2500].map((timeMs) => ({ draft, timeMs })); });
  const shots = await shoot(page, jobs), seen: [string, Shot[]][] = [], alike: string[] = [];
  list.forEach((r, i) => {
    const mine = shots.slice(i * 7, i * 7 + 7), middle = mine.slice(1, 5);
    expect.soft(strongest(mine[0]!, first), `${r.name} 起点跳变`).toBeLessThanOrEqual(1); expect.soft(strongest(mine[6]!, second), `${r.name} 结束后`).toBeLessThanOrEqual(1);
    expect.soft(difference(mine[5]!, second), `${r.name} 结尾跳变`).toBeLessThan(16);
    for (const x of mine) expect.soft(opaque(x), `${r.name} 透明`).toBe(true);
    expect.soft(Math.max(...middle.map((x) => Math.min(difference(x, first), difference(x, second)))), `${r.name} 中段看不出变化`).toBeGreaterThan(4);
    // 闪白本就要全白；其余转场任何时刻都不该晃眼
    if (r.id !== 'transition_fade_white') expect.soft(Math.max(...middle.map(glare)), `${r.name} 近乎全白的面积`).toBeLessThan(0.3);
    alike.push(...seen.filter(([, other]) => middle.every((x, k) => difference(x, other[k]!) <= 3)).map(([name]) => `${r.name} 与 ${name}`));
    seen.push([r.name, middle]);
  });
  expect(alike, '太像的转场').toEqual([]);
  // 四个方向各不相同
  for (const r of list) {
    const p = r.params?.find((x) => x.key === 'direction'); if (p?.type !== 'select') continue;
    const views = await shoot(page, p.options.map((o) => ({ draft: pair(r.id, { direction: o.value }).draft, timeMs: 1800 })));
    for (let i = 0; i < views.length; i++) for (let j = 0; j < i; j++) expect.soft(difference(views[i]!, views[j]!), `${r.name} 方向 ${p.options[i]!.label}`).toBeGreaterThan(2);
  }
});

test('动画：全部可渲染，就位后与原画面一致', async ({ page }) => {
  test.setTimeout(480_000);
  const list = catalog.list('animation').filter((a) => a.target === 'picture'), still = new Stage(page, SMALL); still.clip('photo'); const plain = await still.shot();
  const jobs = list.flatMap((r) => { const s = new Stage(page, SMALL), c = s.clip('photo'); s.run('set_animation', { clipIds: [c], slot: r.slot, resourceId: r.id, durationMs: 1000 }); const t = r.slot === 'out' ? 1000 : 0; return [t + 133, t + 300, t + 533, r.slot === 'out' ? 500 : 1500].map((timeMs) => ({ draft: s.draft, timeMs })); });
  const shots = await shoot(page, jobs);
  list.forEach((r, i) => {
    const mine = shots.slice(i * 4, i * 4 + 4);
    expect.soft(Math.max(...mine.slice(0, 3).map((x) => difference(x, plain))), r.id).toBeGreaterThan(1);
    if (r.slot !== 'loop') expect.soft(difference(mine[3]!, plain), `${r.id} 就位后`).toBeLessThan(0.02);
  });
});

test('输出尺寸不同时效果一致（预览与导出一致）', async ({ page }) => {
  test.setTimeout(480_000);
  const shrink = (s: Shot, k: number) => { const w = s.width / k, h = s.height / k, out = new Float64Array(w * h * 3); for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) for (let c = 0; c < 3; c++) out[(Math.floor(y / k) * w + Math.floor(x / k)) * 3 + c]! += s.pixels[(y * s.width + x) * 4 + c]! / (k * k); return out; };
  for (const [kind, id] of [['effect', 'effect_blur'], ['effect', 'effect_bloom'], ['effect', 'effect_mosaic'], ['effect', 'effect_snow'], ['effect', 'effect_window_shadow'], ['effect', 'effect_shake'], ['filter', 'filter_romance'], ['filter', 'filter_black_gold']] as const) {
    const s = new Stage(page), c = s.clip('photo', { width: 960, height: 540 });
    if (kind === 'effect') s.run('add_effect', { clipIds: [c], resourceId: id }); else s.run('set_filter', { clipIds: [c], resourceId: id });
    s.run('set_mask', { clipIds: [c], mask: { resourceId: 'mask_circle', width: 0.8, height: 0.8, feather: 0.3 } });
    const small = shrink(await s.shot(700, { width: 320, height: 180 }), 4), large = shrink(await s.shot(700, { width: 960, height: 540 }), 12);
    expect(small.reduce((n, v, i) => n + Math.abs(v - large[i]!), 0) / small.length, id).toBeLessThan(4);
  }
});
