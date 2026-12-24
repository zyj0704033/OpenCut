import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Page } from '@playwright/test';
import { FACE_PARTS } from '@opencut/core';
import { expect, test, type AppDriver } from '../../support/app.ts';

const root = join(import.meta.dirname, '../../..');
const missing = ['tests/fixtures/faces/portrait.jpg', 'tests/fixtures/faces/group.jpg', 'apps/web/src/engine/analysis/models/face-mesh.onnx'].filter((f) => !existsSync(join(root, f)));
test.skip(missing.length > 0, `缺少不入库的文件：${missing.join('、')}`);

const out = join(process.env.E2E_TMP ?? tmpdir(), 'beauty');
interface Shot { width: number; height: number; data: Uint8Array }
/** 导出同款渲染：正方形画布 720，直接取像素；同时存图供人工查看 */
async function shot(page: Page, name: string, bypassLooks = false): Promise<Shot> {
  const r = await page.evaluate(async (bypass) => {
    const { player } = window.opencut.services().media;
    player.setRenderOptions(bypass ? { bypassLooks: true } : {}); player.setViewport({ width: 720, height: 720 });
    await player.seek(100); await player.seek(200);
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="preview-canvas"]')!, c = new OffscreenCanvas(canvas.width, canvas.height), g = c.getContext('2d')!;
    g.drawImage(canvas, 0, 0);
    const { data } = g.getImageData(0, 0, c.width, c.height), png = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()), text = (a: Uint8Array | Uint8ClampedArray) => { let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
    return { width: c.width, height: c.height, data: text(data), png: text(png) };
  }, bypassLooks);
  mkdirSync(out, { recursive: true }); writeFileSync(join(out, `${name}.png`), Buffer.from(r.png, 'base64'));
  return { width: r.width, height: r.height, data: new Uint8Array(Buffer.from(r.data, 'base64')) };
}
/** 以 (x, y) 为中心的小块：平均颜色与细节强度（与两像素外四邻的差，不受明暗过渡影响） */
function patch(s: Shot, x: number, y: number, r = 0.022) {
  const at = (px: number, py: number) => (py * s.width + px) * 4, l = (i: number) => s.data[i]! * 0.299 + s.data[i + 1]! * 0.587 + s.data[i + 2]! * 0.114, R = Math.round(r * s.width), cx = Math.round(x * s.width), cy = Math.round(y * s.height);
  let red = 0, green = 0, blue = 0, detail = 0, n = 0;
  for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const p = at(cx + i, cy + j); red += s.data[p]!; green += s.data[p + 1]!; blue += s.data[p + 2]!; detail += Math.abs(4 * l(p) - l(p - 8) - l(p + 8) - l(p - s.width * 8) - l(p + s.width * 8)); n++; }
  return { red: red / n, green: green / n, blue: blue / n, luma: (red * 0.299 + green * 0.587 + blue * 0.114) / n, detail: detail / n };
}
const change = (a: Shot, b: Shot, inside: (x: number, y: number) => boolean) => { let sum = 0, n = 0; for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (inside(x / a.width, y / a.height)) { const p = (y * a.width + x) * 4; sum += Math.abs(a.data[p]! - b.data[p]!) + Math.abs(a.data[p + 1]! - b.data[p + 1]!) + Math.abs(a.data[p + 2]! - b.data[p + 2]!); n += 3; } return sum / n; };

/** 导入图片，铺满方形画布；返回识别到的人脸（点为画面 0..1） */
async function open(app: AppDriver, file: string) {
  await app.newProject({ ratio: '1:1' });
  const [assetId] = await app.importFixtures(`../faces/${file}`), [{ clipId }] = await app.run({ name: 'add_clip', params: { assetId } }) as [{ clipId: string }];
  const faces = await app.page.evaluate(async ({ assetId, clipId }) => {
    const s = window.opencut.services(), asset = window.opencut.draft().assets[assetId]!, source = s.media.createFrameSource(), frame = (await source.getFrame({ asset, sourceMs: 0, stream: 'test' }))!;
    return (await s.faces.getFaces({ clipId, assetId, sourceMs: 0, frame })).map((f) => ({ confidence: f.confidence, points: [...f.points] }));
  }, { assetId: assetId!, clipId });
  const part = (k: keyof typeof FACE_PARTS, face = 0) => { const [start, n] = FACE_PARTS[k], list = Array.from({ length: n }, (_, i) => ({ x: faces[face]!.points[(start + i) * 2]!, y: faces[face]!.points[(start + i) * 2 + 1]! })); return { list, x: list.reduce((a, p) => a + p.x, 0) / n, y: list.reduce((a, p) => a + p.y, 0) / n }; };
  return { clipId, faces, part };
}

test('人脸识别与美颜：自然、只动人脸、可还原', async ({ app }) => {
  const { clipId, faces, part } = await open(app, 'portrait.jpg');
  expect(faces).toHaveLength(1); expect(faces[0]!.confidence).toBeGreaterThan(0.9);
  const oval = part('oval'), eye = part('leftEye'), mouth = part('lipsInner'), nose = part('nose'), left = Math.min(...oval.list.map((p) => p.x)), right = Math.max(...oval.list.map((p) => p.x)), top = Math.min(...oval.list.map((p) => p.y)), bottom = Math.max(...oval.list.map((p) => p.y)), wide = right - left;
  expect(wide).toBeGreaterThan(0.2);
  const away = (x: number, y: number) => x < left - wide || x > right + wide || y > bottom + wide * 1.1, brows = part('leftBrow'), other = part('rightBrow');
  // 额头与脸颊：前者最平整，适合量磨皮；后者用来看颜色
  const forehead = { x: (brows.x + other.x) / 2, y: brows.y * 0.45 + top * 0.55 }, cheek = { x: (eye.x + nose.x) / 2 - wide * 0.1, y: (eye.y + mouth.y) / 2 };
  const set = (beauty: Record<string, number> | null) => app.run({ name: 'set_beauty', params: { clipIds: [clipId], beauty: null } }, ...(beauty ? [{ name: 'set_beauty' as const, params: { clipIds: [clipId], beauty } }] : []));

  const plain = await shot(app.page, '0-原图');
  // 界面一键美颜的力度
  await set({ smooth: 0.4, brighten: 0.2, rosy: 0.15, brightEyes: 0.2, whitenTeeth: 0.25, slimFace: 0.2, bigEyes: 0.15 });
  const natural = await shot(app.page, '1-自然');
  expect(change(plain, natural, away), '远离人脸处不变').toBeLessThan(0.3);
  const total = change(plain, natural, (x, y) => x > left && x < right && y > top && y < bottom);
  expect(total, '人脸上有变化').toBeGreaterThan(1); expect(total, '默认力度应自然').toBeLessThan(14);

  await set({ smooth: 0.8 }); const smooth = await shot(app.page, '2-磨皮');
  const c0 = patch(plain, cheek.x, cheek.y), f0 = patch(plain, forehead.x, forehead.y), f1 = patch(smooth, forehead.x, forehead.y), e0 = patch(plain, eye.x, eye.y), e1 = patch(smooth, eye.x, eye.y);
  expect(f1.detail / f0.detail, '皮肤细节减弱').toBeLessThan(0.75); expect(f1.detail / f0.detail, '仍保留质感').toBeGreaterThan(0.15);
  expect(e1.detail / e0.detail, '眼睛保持清晰').toBeGreaterThan(0.9); expect(Math.abs(f1.luma - f0.luma), '磨皮不改变肤色').toBeLessThan(4);

  await set({ brighten: 0.8 }); const bright = patch(await shot(app.page, '3-美白'), cheek.x, cheek.y);
  expect(bright.luma - c0.luma).toBeGreaterThan(8);
  await set({ rosy: 1 }); const rosy = patch(await shot(app.page, '4-红润'), cheek.x, cheek.y);
  expect(rosy.red - rosy.green).toBeGreaterThan(c0.red - c0.green + 4);
  await set({ whitenTeeth: 1 }); const teeth = await shot(app.page, '5-白牙'), t0 = patch(plain, mouth.x, mouth.y, 0.012), t1 = patch(teeth, mouth.x, mouth.y, 0.012);
  expect(t1.luma, '牙齿变亮').toBeGreaterThan(t0.luma + 3); expect(t1.red - t1.blue, '黄色变淡').toBeLessThan(t0.red - t0.blue);
  await set({ brightEyes: 1 }); await shot(app.page, '6-亮眼');
  for (const [name, beauty] of [['7-瘦脸', { slimFace: 1 }], ['8-大眼', { bigEyes: 1 }], ['9-瘦鼻', { slimNose: 1 }], ['10-下巴长', { chin: 1 }], ['11-下巴短', { chin: -1 }], ['12-嘴大', { mouth: 1 }], ['13-嘴小', { mouth: -1 }], ['14-全开', { smooth: 1, brighten: 1, rosy: 1, brightEyes: 1, whitenTeeth: 1, slimFace: 1, bigEyes: 1, slimNose: 1 }]] as const) {
    await set(beauty); const s = await shot(app.page, name);
    expect(change(plain, s, away), `${name} 不影响远处`).toBeLessThan(0.3);
    expect(change(plain, s, (x, y) => x > left - wide * 0.2 && x < right + wide * 0.2 && y > top && y < bottom + wide * 0.2), `${name} 有变化`).toBeGreaterThan(0.4);
  }
  // 对比原图时跳过美颜；全部归零等于没有
  expect(change(plain, await shot(app.page, 'bypass', true), () => true)).toBeLessThan(0.05);
  await set({ smooth: 0 }); expect(change(plain, await shot(app.page, 'zero'), () => true)).toBeLessThan(0.05);
});

test('多张脸、倒置的脸、缩放与翻转后的位置', async ({ app }) => {
  const { clipId, faces } = await open(app, 'group.jpg');
  expect(faces.length).toBe(5);
  const width = (f: { points: number[] }) => { const xs = f.points.filter((_, i) => i % 2 === 0 && i < 72); return Math.max(...xs) - Math.min(...xs); };
  // 从大到小
  faces.forEach((f, i) => { if (i) expect(width(f)).toBeLessThan(width(faces[i - 1]!) * 1.25); });
  await shot(app.page, 'g0-原图');
  await app.run({ name: 'set_beauty', params: { clipIds: [clipId], beauty: { smooth: 0.8, brighten: 0.5, bigEyes: 1, slimFace: 0.6 } } });
  await shot(app.page, 'g1-多人');
  await app.run({ name: 'set_properties', params: { clipIds: [clipId], properties: { 'transform.scale': 2.2, 'transform.x': 0.25, 'transform.y': -0.35, 'flip.horizontal': true, 'crop.angle': 12, 'crop.left': 0.1 } } });
  await shot(app.page, 'g2-变换后');
});
