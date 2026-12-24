import { CurvesSchema, CropSchema } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { FILTERS, applyRecipe, bakeFilter } from '@/engine/render/filters.ts';
import { cropZoom, layerMatrix, sourceMatrix } from '@/engine/render/geometry.ts';
import { STILL } from '@/engine/render/animations.ts';
import { bakeCurves, parseCube, readCube, sampleCurve } from '@/engine/render/lut.ts';

describe('LUT 与曲线', () => {
  it('解析三维 LUT，忽略注释并读取范围', () => {
    const l = parseCube('# c\nTITLE "x"\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2\n' + Array.from({ length: 8 }, (_, i) => `${i & 1} ${(i >> 1) & 1} ${i >> 2}`).join('\r\n'))!;
    expect(l).toMatchObject({ kind: '3d', size: 2, max: [2, 2, 2] });
    expect([...l.pixels.slice(4, 8)]).toEqual([1, 0, 0, 1]);
  });
  it('解析一维 LUT；残缺或无关文件返回 null', () => {
    expect(parseCube('LUT_1D_SIZE 3\n0 0 0\n.5 .4 .3\n1 1 1')).toMatchObject({ kind: '1d', size: 3 });
    for (const bad of ['', 'hello world', 'LUT_3D_SIZE 2\n0 0 0', 'LUT_3D_SIZE 2\n0 0 abc']) expect(parseCube(bad)).toBeNull();
  });
  it('不能用的文件说明原因', () => {
    const why = (text: string) => { const r = readCube(text); return 'error' in r ? r.error : ''; };
    expect(why('hello')).toContain('不是 .cube'); expect(why('LUT_3D_SIZE 2\n0 0 0')).toContain('应有 8 行，只有 1 行');
    expect(why('LUT_3D_SIZE 2\n0 0 abc')).toContain('第 2 行'); expect(why('LUT_3D_SIZE 300')).toContain('太大'); expect(why('LUT_1D_SIZE 2\nDOMAIN_MAX 0 0 0\n0 0 0\n1 1 1')).toContain('输入范围');
  });
  it('很长的一维表重新取样，数值不变', () => {
    const l = parseCube(`LUT_1D_SIZE 16384\n${Array.from({ length: 16384 }, (_, i) => { const v = i / 16383; return `${v} ${v * v} ${1 - v}`; }).join('\n')}`)!;
    expect(l.size).toBe(4096);
    for (const i of [0, 1000, 4095]) { const v = i / 4095; expect(l.pixels[i * 4]).toBeCloseTo(v, 5); expect(l.pixels[i * 4 + 1]).toBeCloseTo(v * v, 4); expect(l.pixels[i * 4 + 2]).toBeCloseTo(1 - v, 5); }
  });
  it('曲线经过控制点、单调且不过冲', () => {
    const p = [{ x: 0, y: 0 }, { x: 0.2, y: 0.6 }, { x: 0.8, y: 0.65 }, { x: 1, y: 1 }];
    for (const q of p) expect(sampleCurve(p, q.x)).toBeCloseTo(q.y, 6);
    let last = 0;
    for (let i = 0; i <= 200; i++) { const y = sampleCurve(p, i / 200); expect(y).toBeGreaterThanOrEqual(last - 1e-9); last = y; }
    const flat = bakeCurves(CurvesSchema.parse({}));
    expect(flat[128 * 4]).toBeCloseTo(128 / 255, 5);
  });
});

describe('滤镜配方', () => {
  it('每个滤镜都保持灰阶明暗次序，且彼此差异明显', () => {
    const probe: [number, number, number][] = [[0.1, 0.1, 0.1], [0.5, 0.5, 0.5], [0.9, 0.9, 0.9], [0.85, 0.6, 0.5], [0.3, 0.55, 0.85], [0.3, 0.6, 0.25], [0.9, 0.3, 0.2]];
    const looks = Object.entries(FILTERS).map(([id, r]) => {
      const luma = (v: number) => { const c = applyRecipe(r, [v, v, v]); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
      for (let i = 1; i <= 20; i++) expect(luma(i / 20), id).toBeGreaterThanOrEqual(luma((i - 1) / 20) - 0.004);
      return [id, probe.flatMap((c) => applyRecipe(r, c))] as const;
    });
    for (let i = 0; i < looks.length; i++) for (let j = i + 1; j < looks.length; j++) {
      const d = Math.sqrt(looks[i]![1].reduce((s, v, k) => s + (v - looks[j]![1][k]!) ** 2, 0) / 21);
      expect(d, `${looks[i]![0]} 与 ${looks[j]![0]} 太接近`).toBeGreaterThan(0.025);
    }
  });
  it('烘焙顺序为红色最快', () => {
    const t = bakeFilter({}, 3);
    expect([...t.slice(4, 7)]).toEqual([0.5, 0, 0]);
    expect([...t.slice(9 * 4, 9 * 4 + 3)]).toEqual([0, 0, 0.5]);
  });
});

describe('几何', () => {
  const apply = (m: number[], u: number, v: number) => { const w = m[2]! * u + m[5]! * v + m[8]!; return [(m[0]! * u + m[3]! * v + m[6]!) / w, (m[1]! * u + m[4]! * v + m[7]!) / w]; };
  const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 5));
  const size = { width: 200, height: 100 };
  it('裁剪、翻转与转正', () => {
    const crop = CropSchema.parse({ left: 0.1, right: 0.4, top: 0.2 });
    near(apply(sourceMatrix(size, crop, null, 0), 0, 0), [0.1, 0.2]);
    near(apply(sourceMatrix(size, crop, { horizontal: true, vertical: false }, 0), 0, 0), [0.6, 0.2]);
    // 顺时针 90°：正向画面的左上角来自纹理左下角
    near(apply(sourceMatrix(size, null, null, 90), 0, 0), [0, 1]);
    near(apply(sourceMatrix(size, null, null, 270), 0, 0), [1, 0]);
  });
  it('裁剪旋转自动放大到不露空角', () => {
    expect(cropZoom(CropSchema.parse({ left: 0.3, right: 0.3, top: 0.3, bottom: 0.3, angle: 5 }), size)).toBe(1);
    for (const angle of [-45, -10, 7, 30, 45]) {
      const m = sourceMatrix(size, CropSchema.parse({ left: 0.05, angle }), null, 0);
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) for (const x of apply(m, u!, v!)) { expect(x).toBeGreaterThan(-1e-6); expect(x).toBeLessThan(1 + 1e-6); }
    }
  });
  it('图层矩阵：静止时正好铺满，位移以自身宽高为单位', () => {
    const box = { cx: 100, cy: 50, width: 200, height: 100, rotation: 0 };
    near(apply(layerMatrix(box, STILL, size), 0, 0), [-1, -1]);
    near(apply(layerMatrix(box, STILL, size), 1, 1), [1, 1]);
    near(apply(layerMatrix(box, { ...STILL, x: -1 }, size), 1, 0), [-1, -1]);
    near(apply(layerMatrix({ ...box, rotation: 180 }, STILL, size), 0, 0), [1, 1]);
  });
});
