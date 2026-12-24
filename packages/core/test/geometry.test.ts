import { describe, expect, it } from 'vitest';
import { CropSchema, pictureToSource, sourceToPicture } from '../src/index.ts';

describe('画面坐标换算', () => {
  it('pictureToSource 与 sourceToPicture 互逆：裁剪、裁剪旋转、翻转、防抖同时存在', () => {
    const size = { width: 1280, height: 720 };
    for (const crop of [CropSchema.parse({}), CropSchema.parse({ left: 0.1, top: 0.2, right: 0.05, angle: 12 })])
      for (const flip of [{ horizontal: false, vertical: false }, { horizontal: true, vertical: true }])
        for (const shift of [null, { x: 0.03, y: -0.02, rotation: 2.5, scale: 1.12 }])
          for (const p of [{ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.85 }]) {
            const back = pictureToSource(sourceToPicture(p, { crop, flip }, size, shift), { crop, flip }, size, shift);
            expect(back.x).toBeCloseTo(p.x, 6); expect(back.y).toBeCloseTo(p.y, 6);
          }
  });
});
