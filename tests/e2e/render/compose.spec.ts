import { BLEND_MODES, clipBox, combineMasks, isVisualClip, toBoxSpace, type Mask, type MaskMode } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { Stage, type Rgba, type Shot } from './stage.ts';

const near = (actual: Rgba | number[], expected: number[], tolerance = 3, note = '') =>
  expect(expected.every((v, i) => Math.abs(actual[i]! - v) <= tolerance), `${note} 实际 ${actual} 应为 ${expected}`).toBe(true);
const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], YELLOW = [255, 255, 0], BLACK = [0, 0, 0];
/** 覆盖比例：满足条件的像素占比 */
const share = (s: Shot, test_: (r: number, g: number, b: number) => boolean) => { let n = 0; for (let i = 0; i < s.pixels.length; i += 4) if (test_(s.pixels[i]!, s.pixels[i + 1]!, s.pixels[i + 2]!)) n++; return n / (s.width * s.height); };

test.beforeEach(async ({ app }) => { await app.page.goto('/'); await app.page.waitForFunction(() => Boolean(window.opencut)); });

test('变换、裁剪、翻转、旋转与素材方向', async ({ page }) => {
  const s = new Stage(page), id = s.clip('quad');
  let shot = await s.shot();
  for (const [x, y, c] of [[0.02, 0.02, RED], [0.98, 0.02, GREEN], [0.02, 0.98, BLUE], [0.98, 0.98, YELLOW], [0.49, 0.49, RED], [0.51, 0.51, YELLOW]] as const) near(shot.at(x, y), [...c, 255]);

  s.set(id, { 'flip.horizontal': true }); shot = await s.shot();
  near(shot.at(0.1, 0.1), GREEN); near(shot.at(0.1, 0.9), YELLOW);
  s.set(id, { 'flip.horizontal': false, 'flip.vertical': true }); shot = await s.shot();
  near(shot.at(0.1, 0.1), BLUE);

  // 缩小一半并移到右下
  s.set(id, { 'flip.vertical': false, 'transform.scale': 0.5, 'transform.x': 0.25, 'transform.y': 0.25 }); shot = await s.shot();
  near(shot.at(0.45, 0.45), BLACK); near(shot.at(0.52, 0.52), RED); near(shot.at(0.98, 0.98), YELLOW);

  // 顺时针 90 度：左上来自原左下
  s.set(id, { 'transform.x': 0, 'transform.y': 0, 'transform.rotation': 90 }); shot = await s.shot();
  near(shot.at(0.47, 0.4), BLUE, 3, '旋转后左上'); near(shot.at(0.53, 0.4), RED); near(shot.at(0.53, 0.6), GREEN);

  // 只留右下象限，仍按比例放满画布
  s.set(id, { 'transform.rotation': 0, 'transform.scale': 1, 'crop.left': 0.5, 'crop.top': 0.5 }); shot = await s.shot();
  near(shot.at(0.02, 0.02), YELLOW); near(shot.at(0.98, 0.5), YELLOW);

  // 裁剪框内旋转不露空角
  s.set(id, { 'crop.left': 0, 'crop.top': 0, 'crop.angle': 20 }); shot = await s.shot();
  for (const [x, y] of [[0, 0], [0.999, 0], [0, 0.999], [0.999, 0.999]] as const) expect(Math.max(...shot.at(x, y).slice(0, 3))).toBeGreaterThan(200);

  for (const rotation of [90, 180, 270]) {
    const t = new Stage(page); t.clip(`quad@${rotation}`);
    const r = await t.shot(), expected = { 90: [BLUE, RED, YELLOW, GREEN], 180: [YELLOW, BLUE, GREEN, RED], 270: [GREEN, YELLOW, RED, BLUE] }[rotation]!;
    [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].forEach(([x, y], i) => near(r.at(x!, y!), expected[i]!, 3, `方向 ${rotation}`));
  }
});

test('画面位置与 clipBox 一致，边缘抗锯齿', async ({ page }) => {
  const s = new Stage(page); s.clip('solid:#000000');
  const id = s.over('solid:#ffffff', { width: 200, height: 100 });
  s.set(id, { 'transform.scale': 0.6, 'transform.stretchX': 0.8, 'transform.x': 0.1, 'transform.y': -0.08, 'transform.rotation': 27 });
  const shot = await s.shot(), clip = s.find(id);
  if (!isVisualClip(clip)) throw new Error('类型不符');
  const box = clipBox(clip, s.draft.canvas, { width: 200, height: 100 });
  let soft = 0; const wrong: string[] = [];
  for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
    const q = toBoxSpace(box, { x: x + 0.5, y: y + 0.5 }), d = Math.max(Math.abs(q.x) - box.width / 2, Math.abs(q.y) - box.height / 2), v = shot.pixels[(y * 320 + x) * 4]!;
    if (d < -1.5 && v <= 250) wrong.push(`内部 ${x},${y}=${v}`);
    if (d > 1.5 && v >= 5) wrong.push(`外部 ${x},${y}=${v}`);
    if (v > 20 && v < 235) soft++;
  }
  expect(wrong).toEqual([]); expect(soft, '边缘有过渡像素').toBeGreaterThan(80);
});

test('全部混合模式与标准公式一致', async ({ page }) => {
  const B = [0.8, 0.35, 0.15], S = [0.3, 0.55, 0.9], hex = (c: number[]) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
  const lum = (c: number[]) => 0.3 * c[0]! + 0.59 * c[1]! + 0.11 * c[2]!, sat = (c: number[]) => Math.max(...c) - Math.min(...c);
  const setLum = (c: number[], l: number) => { let r = c.map((v) => v + l - lum(c)); const n = Math.min(...r), x = Math.max(...r); if (n < 0) r = r.map((v) => l + ((v - l) * l) / (l - n)); if (x > 1) r = r.map((v) => l + ((v - l) * (1 - l)) / (x - l)); return r; };
  const setSat = (c: number[], s: number) => { const n = Math.min(...c), x = Math.max(...c); return c.map((v) => ((v - n) * s) / (x - n)); };
  const each = (f: (b: number, s: number) => number) => B.map((b, i) => f(b, S[i]!)), hard = (b: number, s: number) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));
  const expected: Record<(typeof BLEND_MODES)[number], number[]> = {
    normal: S, darken: each(Math.min), multiply: each((b, s) => b * s), colorBurn: each((b, s) => 1 - Math.min(1, (1 - b) / s)), lighten: each(Math.max), screen: each((b, s) => b + s - b * s),
    colorDodge: each((b, s) => Math.min(1, b / (1 - s))), add: each((b, s) => Math.min(1, b + s)), overlay: each((b, s) => hard(s, b)), hardLight: each(hard),
    softLight: each((b, s) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b))),
    difference: each((b, s) => Math.abs(b - s)), exclusion: each((b, s) => b + s - 2 * b * s),
    hue: setLum(setSat(S, sat(B)), lum(B)), saturation: setLum(setSat(B, sat(S)), lum(B)), color: setLum(S, lum(B)), luminosity: setLum(B, lum(S)),
  };
  for (const mode of BLEND_MODES) {
    const s = new Stage(page); s.clip(`solid:${hex(B)}`);
    const id = s.over(`solid:${hex(S)}`);
    s.set(id, { blendMode: mode, 'transform.scale': 0.5 });
    let shot = await s.shot();
    near(shot.at(0.5, 0.5), expected[mode].map((v) => v * 255), 3, mode); near(shot.at(0.05, 0.05), B.map((v) => v * 255), 2, `${mode} 外侧`);
    s.set(id, { opacity: 0.4 }); shot = await s.shot();
    near(shot.at(0.5, 0.5), expected[mode].map((v, i) => (v * 0.4 + B[i]! * 0.6) * 255), 3, `${mode} 40%`);
  }
});

test('半透明素材的预乘与混合正确', async ({ page }) => {
  const s = new Stage(page); s.clip('solid:#0000ff');
  const id = s.over('half');
  let shot = await s.shot(); near(shot.at(0.25, 0.5), RED); near(shot.at(0.75, 0.5), BLUE);
  // 调色后透明区域仍透明，边缘不出现黑边
  s.run('set_color', { clipIds: [id], basic: { exposure: 30 } }); s.set(id, { opacity: 0.5 }); shot = await s.shot();
  near(shot.at(0.75, 0.5), BLUE); near(shot.at(0.25, 0.5), [128, 0, 128], 4);
});

test('背景：颜色、模糊、图片与片段自带背景', async ({ page }) => {
  const s = new Stage(page), id = s.clip('quad', { width: 90, height: 180 });
  s.run('set_background', { background: { type: 'color', color: '#336699' } });
  let shot = await s.shot(); near(shot.at(0.05, 0.5), [0x33, 0x66, 0x99]); near(shot.at(0.45, 0.1), RED);
  s.run('set_background', { background: { type: 'blur', amount: 0.5 } }); shot = await s.shot();
  const [r, g, b, a] = shot.at(0.05, 0.47); expect(a).toBe(255); expect(r).toBeGreaterThan(120); expect(g + b, '左侧是模糊放大的红色，并混入邻近颜色').toBeGreaterThan(5);
  near(shot.at(0.45, 0.1), RED);
  s.run('set_background', { background: { type: 'image', assetId: s.asset('edge', 100, 100) } }); shot = await s.shot();
  near(shot.at(0.05, 0.5), BLACK); near(shot.at(0.95, 0.5), [255, 255, 255]);
  s.run('set_background', { clipIds: [id], background: { type: 'color', color: '#ff00ff' } }); shot = await s.shot(); near(shot.at(0.05, 0.5), [255, 0, 255]);
});

test('蒙版：六种形状、反转、旋转、羽化、圆角', async ({ page }) => {
  const s = new Stage(page), id = s.clip('solid:#ffffff'), white = (x: Shot) => share(x, (r) => r > 127);
  const mask = async (m: Record<string, unknown>) => { s.run('set_mask', { clipIds: [id], mask: null }); s.run('set_mask', { clipIds: [id], mask: m as never }); return s.shot(); };
  let shot = await mask({ resourceId: 'mask_linear' }); near(shot.at(0.5, 0.2), [255, 255, 255]); near(shot.at(0.5, 0.8), BLACK); expect(white(shot)).toBeCloseTo(0.5, 1);
  shot = await mask({ resourceId: 'mask_linear', rotation: 90 }); near(shot.at(0.8, 0.5), [255, 255, 255], 3, '顺时针 90 度后保留右侧'); near(shot.at(0.2, 0.5), BLACK);
  shot = await mask({ resourceId: 'mask_mirror', height: 0.4, y: 0.1 }); expect(white(shot)).toBeCloseTo(0.4, 1); near(shot.at(0.5, 0.75), [255, 255, 255]); near(shot.at(0.5, 0.35), BLACK);
  shot = await mask({ resourceId: 'mask_circle', width: 0.5, height: 0.5 }); expect(white(shot)).toBeCloseTo(Math.PI / 16, 2);
  shot = await mask({ resourceId: 'mask_circle', width: 0.5, height: 0.5, invert: true }); expect(white(shot)).toBeCloseTo(1 - Math.PI / 16, 2); near(shot.at(0.5, 0.5), BLACK);
  shot = await mask({ resourceId: 'mask_rectangle', width: 0.6, height: 0.4 }); expect(white(shot)).toBeCloseTo(0.24, 2);
  const corner = shot.at(0.205, 0.31);
  shot = await mask({ resourceId: 'mask_rectangle', width: 0.6, height: 0.4, roundness: 1 }); expect(corner[0]).toBeGreaterThan(200); expect(shot.at(0.205, 0.31)[0]).toBeLessThan(20);
  shot = await mask({ resourceId: 'mask_heart', width: 0.5, height: 0.8 }); near(shot.at(0.5, 0.6), [255, 255, 255]); near(shot.at(0.5, 0.12), BLACK, 3, '心形上方凹口'); expect(white(shot)).toBeGreaterThan(0.2); expect(shot.at(0.5, 0.87)[0]).toBeGreaterThan(100);
  shot = await mask({ resourceId: 'mask_star', width: 0.5, height: 0.8 }); near(shot.at(0.5, 0.5), [255, 255, 255]); near(shot.at(0.3, 0.2), BLACK); expect(shot.at(0.5, 0.14)[0], '尖角朝上').toBeGreaterThan(60); near(shot.at(0.5, 0.85), BLACK);
  // 羽化 1：过渡总宽为短边一半（90 像素），中点为一半
  shot = await mask({ resourceId: 'mask_linear', feather: 1 });
  expect(shot.at(0.5, 0.5)[0]).toBeGreaterThan(115); expect(shot.at(0.5, 0.5)[0]).toBeLessThan(140); near(shot.at(0.5, 0.24), [255, 255, 255], 3); near(shot.at(0.5, 0.76), BLACK); expect(shot.at(0.5, 0.38)[0]).toBeLessThan(250);
  // 羽化随圆形拉伸仍均匀
  shot = await mask({ resourceId: 'mask_circle', width: 0.8, height: 0.4, feather: 0.3 }); expect(Math.abs(shot.at(0.5, 0.3)[0] - shot.at(0.1, 0.5)[0])).toBeLessThan(25);
});

test('多个蒙版：合并结果与 core 的 combineMasks 逐点一致', async ({ page }) => {
  const W = 320, H = 180;
  type Shape = { mode: MaskMode; resourceId: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; invert?: boolean; opacity?: number; enabled?: boolean };
  /** 硬边蒙版在画面某点的覆盖率；离边缘太近的点不比较，返回 null */
  const cover = (m: Mask, px: number, py: number): number | null => {
    const r = (-m.rotation * Math.PI) / 180, dx = px - W / 2 - m.x * W, dy = py - H / 2 - m.y * H, x = dx * Math.cos(r) - dy * Math.sin(r), y = dx * Math.sin(r) + dy * Math.cos(r), a = (m.width * W) / 2, b = (m.height * H) / 2;
    const d = m.resourceId === 'mask_linear' ? y : m.resourceId === 'mask_circle' ? (Math.hypot(x / a, y / b) - 1) * Math.min(a, b) : Math.max(Math.abs(x) - a, Math.abs(y) - b);
    return Math.abs(d) < 3 ? null : (d < 0) !== m.invert ? 1 : 0;
  };
  const circle = { resourceId: 'mask_circle', width: 0.45, height: 0.7 }, box = { resourceId: 'mask_rectangle', width: 0.4, height: 0.5 };
  const cases: [string, Shape[]][] = [
    ['相加', [{ ...circle, mode: 'add', x: -0.15 }, { ...circle, mode: 'add', x: 0.15 }]],
    ['相减成环', [{ ...circle, mode: 'add' }, { ...circle, mode: 'subtract', width: 0.25, height: 0.4 }]],
    ['相交', [{ ...circle, mode: 'add', x: -0.1 }, { ...box, mode: 'intersect', x: 0.1, rotation: 20 }]],
    ['排除', [{ ...box, mode: 'add', x: -0.1 }, { ...box, mode: 'exclude', x: 0.1, y: 0.1 }]],
    ['首个相减', [{ ...circle, mode: 'subtract' }]],
    ['首个相交再相减', [{ resourceId: 'mask_linear', mode: 'intersect', rotation: 30 }, { ...box, mode: 'subtract', invert: true, opacity: 0.6 }]],
    ['强度与停用', [{ ...circle, mode: 'add', opacity: 0.5 }, { ...box, mode: 'add', enabled: false }, { ...box, mode: 'intersect', x: 0.1, opacity: 0.4 }, { ...circle, mode: 'exclude', x: 0.2, opacity: 0.7 }]],
    ['八个', Array.from({ length: 8 }, (_, i): Shape => ({ resourceId: i % 2 ? 'mask_circle' : 'mask_rectangle', mode: (['add', 'add', 'subtract', 'exclude'] as const)[i % 4]!, x: -0.35 + i * 0.1, y: i % 3 ? 0.1 : -0.1, width: 0.25, height: 0.5, opacity: 1 - i * 0.05 }))],
  ];
  for (const [name, masks] of cases) {
    const s = new Stage(page); s.clip('solid:#000000');
    const id = s.over('solid:#ffffff');
    for (const mask of masks) s.run('add_mask', { clipIds: [id], mask });
    const shot = await s.shot(), clip = s.find(id);
    if (!isVisualClip(clip) || !('masks' in clip)) throw new Error('类型不符');
    let checked = 0; const wrong: string[] = [], levels = new Set<number>();
    for (let y = 2; y < H; y += 5) for (let x = 2; x < W; x += 5) {
      if (clip.masks.some((m) => m.enabled && cover(m, x + 0.5, y + 0.5) === null)) continue;
      const expected = Math.round(combineMasks(clip.masks, (m) => cover(m, x + 0.5, y + 0.5) ?? 0) * 255), v = shot.pixels[(y * W + x) * 4]!;
      checked++; levels.add(expected);
      if (Math.abs(v - expected) > 2) wrong.push(`${x},${y}: ${v} 应为 ${expected}`);
    }
    expect(wrong.slice(0, 5), name).toEqual([]); expect(checked, name).toBeGreaterThan(1200); expect(levels.size, `${name} 应有不同层次`).toBeGreaterThan(1);
  }
});

test('色度抠图：不均匀绿幕抠净，主体保留并去溢色', async ({ page }) => {
  const s = new Stage(page); s.clip('solid:#ff00ff'); const id = s.over('green');
  s.run('set_chroma_key', { clipIds: [id], chromaKey: { color: '#06a835', similarity: 0.4, smoothness: 0.1, spill: 0.5 } });
  const shot = await s.shot();
  for (const [x, y] of [[0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95], [0.5, 0.15]] as const) near(shot.at(x, y), [255, 0, 255], 6, `背景 ${x},${y}`);
  near(shot.at(0.4, 0.6), [0xd9, 0xa0, 0x7c], 12, '肤色'); near(shot.at(0.5, 0.5), [255, 255, 255], 4, '白色'); near(shot.at(0.5, 0.9), [32, 32, 32], 6, '深色');
  // 边缘没有绿边
  for (let x = 88; x < 104; x++) { const [r, g, b] = shot.at(x / 320, 0.6); expect(g, `x=${x}`).toBeLessThan(Math.max(r, b) + 6); }
});

test('智能抠像：遮罩、反选、描边；无遮罩时原样显示', async ({ page }) => {
  const s = new Stage(page); s.clip('solid:#0000ff'); const id = s.over('solid:#ff0000');
  const cut = (c: Record<string, unknown>) => s.run('set_cutout', { clipIds: [id], cutout: { target: 'person', invert: false, feather: 0, expand: 0, outline: null, ...c } as never });
  const red = (x: Shot) => share(x, (r) => r > 127), oval = (Math.PI * 40 * 30) / (160 * 90);
  cut({}); near((await s.shot()).at(0.1, 0.1), RED);
  let shot = await s.shot(500, { matte: true }); near(shot.at(0.5, 0.5), RED); near(shot.at(0.1, 0.1), BLUE); expect(red(shot)).toBeCloseTo(oval, 1);
  cut({ expand: 0.6 }); expect(red(await s.shot(500, { matte: true }))).toBeGreaterThan(oval * 1.05);
  cut({ expand: -0.6 }); expect(red(await s.shot(500, { matte: true }))).toBeLessThan(oval * 0.95);
  cut({ feather: 1 }); const edge = (await s.shot(500, { matte: true })).at(0.5, 1 / 6 + 0.01); expect(edge[0]).toBeGreaterThan(60); expect(edge[0]).toBeLessThan(200);
  cut({ invert: true }); shot = await s.shot(500, { matte: true }); near(shot.at(0.5, 0.5), BLUE); near(shot.at(0.1, 0.1), RED);
  for (const style of ['solid', 'dashed', 'glow']) {
    cut({ outline: { style, color: '#ffffff', width: 0.05 } }); shot = await s.shot(500, { matte: true });
    near(shot.at(0.5, 0.5), RED); near(shot.at(0.02, 0.02), BLUE, 6); const ring = share(shot, (r, g, b) => r > 200 && g > 200 && b > 200); expect(ring, style).toBeGreaterThan(0.002); expect(ring, style).toBeLessThan(0.12);
  }
  // 抠像与裁剪、翻转对齐
  cut({}); s.set(id, { 'crop.left': 0.5 }); shot = await s.shot(500, { matte: true }); near(shot.at(0.27, 0.5), RED, 5, '裁掉左半后主体在画面左侧'); near(shot.at(0.7, 0.5), BLUE);
});

test('复合片段、隐藏片段、文字贴纸混合与转场背景', async ({ page }) => {
  const s = new Stage(page), base = s.clip('solid:#ffffff'), top = s.over('quad');
  s.set(top, { 'transform.scale': 0.5 });
  const before = await s.shot();
  const { clipId } = s.run('create_compound', { clipIds: [base, top] });
  const shot = await s.shot(); near(shot.at(0.3, 0.3), before.at(0.3, 0.3)); near(shot.at(0.7, 0.7), YELLOW); near(shot.at(0.05, 0.05), [255, 255, 255]);
  s.set(clipId, { 'transform.scale': 0.5, opacity: 0.5 }); const half = await s.shot(); near(half.at(0.4, 0.4), [128, 0, 0], 3); near(half.at(0.1, 0.1), BLACK);
  near((await s.shot(500, { hidden: [clipId] })).at(0.4, 0.4), BLACK);

  const t = new Stage(page), a = t.clip('solid:#ff0000', { width: 90, height: 180 }); t.clip('solid:#00ff00', { width: 90, height: 180 });
  t.run('set_background', { clipIds: [a], background: { type: 'color', color: '#ffffff' } });
  t.run('add_transition', { clipIds: [a], resourceId: 'transition_dissolve', durationMs: 1000 });
  const mid = await t.shot(2000); near(mid.at(0.5, 0.5), [128, 128, 0], 6); near(mid.at(0.05, 0.5), [128, 128, 128], 6, '背景交叉淡化');
  // 滑动时背景随片段一起移动：白底片段推走后，左侧是后一片段的黑底
  t.run('add_transition', { clipIds: [a], resourceId: 'transition_push', durationMs: 1000, params: { direction: 'left' } });
  const push = await t.shot(2000); near(push.at(0.05, 0.5), RED, 6, '前一片段移到左缘'); near(push.at(0.3, 0.5), [255, 255, 255], 6, '白色背景跟随'); near(push.at(0.7, 0.5), BLACK, 6); near(push.at(0.97, 0.5), GREEN, 6);
});
