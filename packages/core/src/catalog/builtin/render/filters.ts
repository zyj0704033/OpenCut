import type { FilterResource } from '../../types.ts';

const filter = (id: string, name: string, category: string, description: string, tags: string[]): FilterResource =>
  ({ id: `filter_${id}`, kind: 'filter', name, category, description, tags });

export const filterResources: FilterResource[] = [
  filter('clear', '清晰', '基础', '提亮并增强对比与饱和，画面通透', ['通透', '明亮', '日常']),
  filter('warm_film', '暖调胶片', '复古胶片', '偏暖、暗部抬起的胶片感', ['胶片', '暖色', '复古', '怀旧']),
  filter('cool_blue', '冷蓝', '影视级', '阴影偏蓝的冷峻电影色调', ['冷色', '电影', '夜景']),
  filter('mono', '黑白', '黑白', '中性黑白，对比略强', ['黑白', '单色', '纪实']),
];
