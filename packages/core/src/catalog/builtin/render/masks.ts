import type { MaskResource } from '../../types.ts';

const mask = (id: string, name: string, description: string, extra: Partial<MaskResource> = {}): MaskResource =>
  ({ id: `mask_${id}`, kind: 'mask', name, description, tags: ['蒙版', name], category: '蒙版', ...extra });

/** 形状含义见 docs/contracts.md「蒙版几何」。 */
export const maskResources: MaskResource[] = [
  mask('linear', '线性', '以一条直线为界保留上方', { defaults: { width: 1, height: 0.5 } }),
  mask('mirror', '镜面', '保留两条平行线之间的带状区域', { defaults: { width: 1, height: 0.5 } }),
  mask('circle', '圆形', '椭圆形区域'),
  mask('rectangle', '矩形', '矩形区域，可调圆角', { supportsRoundness: true }),
  mask('heart', '爱心', '心形区域'),
  mask('star', '星形', '五角星区域'),
];
