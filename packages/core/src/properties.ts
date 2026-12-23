import type { PropertyDisplay, ParamDef } from './catalog/types.ts';
import type { ResourceCatalog } from './catalog/catalog.ts';
import {
  BASIC_ADJUSTMENTS, BLEND_MODES, HSL_CHANNELS, WHEELS, ColorAdjustSchema, HslSchema, WheelsSchema, CurvesSchema,
  type Clip, type ClipType,
} from './schema/index.ts';

export interface PropertyMeta {
  path: string;
  label: string;
  /** 分组名，界面重置与复制属性以此为单位 */
  group: PropertyGroup;
  type: 'number' | 'boolean' | 'enum' | 'color' | 'string';
  min?: number; max?: number; step?: number;
  default: number | boolean | string;
  options?: { value: string; label: string }[];
  display?: PropertyDisplay;
  /** 可打关键帧（仅数值） */
  animatable: boolean;
}
export type PropertyGroup =
  | 'transform' | 'crop' | 'blend' | 'mask' | 'chromaKey' | 'cutout' | 'color' | 'filter' | 'effects' | 'audio' | 'text' | 'params' | 'general';

const PICTURE: ClipType[] = ['video', 'image', 'compound'];
const VISUAL: ClipType[] = [...PICTURE, 'text', 'sticker'];
const TIMED: ClipType[] = ['video', 'compound', 'audio'];
const ALL: ClipType[] = [...VISUAL, 'audio', 'effect', 'filter', 'adjustment'];

type Entry = PropertyMeta & { types: readonly ClipType[] };
const table = new Map<string, Entry>();
const num = (types: ClipType[], group: PropertyGroup, path: string, label: string, min: number, max: number, def: number, step: number,
  display: PropertyDisplay = 'number', animatable = true) =>
  table.set(path, { types, group, path, label, type: 'number', min, max, step, default: def, display, animatable });
const bool = (types: ClipType[], group: PropertyGroup, path: string, label: string, def: boolean) =>
  table.set(path, { types, group, path, label, type: 'boolean', default: def, animatable: false });
const choice = (types: ClipType[], group: PropertyGroup, path: string, label: string, options: [string, string][]) =>
  table.set(path, { types, group, path, label, type: 'enum', options: options.map(([value, l]) => ({ value, label: l })), default: options[0]![0], animatable: false });
const color = (types: ClipType[], group: PropertyGroup, path: string, label: string, def: string) =>
  table.set(path, { types, group, path, label, type: 'color', default: def, animatable: false });

num(VISUAL, 'transform', 'transform.x', '位置 X', -10, 10, 0, 0.001);
num(VISUAL, 'transform', 'transform.y', '位置 Y', -10, 10, 0, 0.001);
num(VISUAL, 'transform', 'transform.scale', '缩放', 0.01, 50, 1, 0.01, 'percent');
num(VISUAL, 'transform', 'transform.stretchX', '横向拉伸', 0.01, 50, 1, 0.01, 'percent');
num(VISUAL, 'transform', 'transform.stretchY', '纵向拉伸', 0.01, 50, 1, 0.01, 'percent');
num(VISUAL, 'transform', 'transform.rotation', '旋转', -36000, 36000, 0, 1, 'degree');
num(VISUAL, 'blend', 'opacity', '不透明度', 0, 1, 1, 0.01, 'percent');

export const BLEND_MODE_LABELS: Record<(typeof BLEND_MODES)[number], string> = {
  normal: '正常', darken: '变暗', multiply: '正片叠底', colorBurn: '颜色加深', lighten: '变亮', screen: '滤色', colorDodge: '颜色减淡',
  add: '线性减淡', overlay: '叠加', softLight: '柔光', hardLight: '强光', difference: '差值', exclusion: '排除',
  hue: '色相', saturation: '饱和度', color: '颜色', luminosity: '明度',
};
choice(VISUAL, 'blend', 'blendMode', '混合模式', BLEND_MODES.map((m) => [m, BLEND_MODE_LABELS[m]]));
bool([...PICTURE, 'sticker'], 'transform', 'flip.horizontal', '水平翻转', false);
bool([...PICTURE, 'sticker'], 'transform', 'flip.vertical', '垂直翻转', false);
for (const [k, l] of [['left', '左裁剪'], ['top', '上裁剪'], ['right', '右裁剪'], ['bottom', '下裁剪']] as const) num(PICTURE, 'crop', `crop.${k}`, l, 0, 0.99, 0, 0.001, 'percent');
num(PICTURE, 'crop', 'crop.angle', '裁剪旋转', -45, 45, 0, 0.1, 'degree');

num(PICTURE, 'mask', 'mask.x', '蒙版 X', -5, 5, 0, 0.001);
num(PICTURE, 'mask', 'mask.y', '蒙版 Y', -5, 5, 0, 0.001);
num(PICTURE, 'mask', 'mask.width', '蒙版宽', 0, 10, 0.5, 0.01, 'percent');
num(PICTURE, 'mask', 'mask.height', '蒙版高', 0, 10, 0.5, 0.01, 'percent');
num(PICTURE, 'mask', 'mask.rotation', '蒙版旋转', -36000, 36000, 0, 1, 'degree');
num(PICTURE, 'mask', 'mask.feather', '羽化', 0, 1, 0, 0.01, 'percent');
num(PICTURE, 'mask', 'mask.roundness', '圆角', 0, 1, 0, 0.01, 'percent');
bool(PICTURE, 'mask', 'mask.invert', '反转蒙版', false);

color(PICTURE, 'chromaKey', 'chromaKey.color', '抠除颜色', '#00ff00');
num(PICTURE, 'chromaKey', 'chromaKey.similarity', '强度', 0, 1, 0.4, 0.01, 'percent');
num(PICTURE, 'chromaKey', 'chromaKey.smoothness', '边缘平滑', 0, 1, 0.1, 0.01, 'percent');
num(PICTURE, 'chromaKey', 'chromaKey.spill', '去溢色', 0, 1, 0.5, 0.01, 'percent');
choice(PICTURE, 'cutout', 'cutout.target', '抠像对象', [['person', '人像'], ['foreground', '主体']]);
bool(PICTURE, 'cutout', 'cutout.invert', '反选', false);
num(PICTURE, 'cutout', 'cutout.feather', '边缘羽化', 0, 1, 0.1, 0.01, 'percent');
num(PICTURE, 'cutout', 'cutout.expand', '边缘扩展', -1, 1, 0, 0.01, 'percent');
num(PICTURE, 'filter', 'filter.intensity', '滤镜强度', 0, 1, 1, 0.01, 'percent');

export const ADJUSTMENT_LABELS: Record<(typeof BASIC_ADJUSTMENTS)[number], string> = {
  temperature: '色温', tint: '色调', saturation: '饱和度', vibrance: '自然饱和度', brightness: '亮度', contrast: '对比度', exposure: '光感',
  highlights: '高光', shadows: '阴影', whites: '白色', blacks: '黑色', fade: '褪色', sharpen: '锐化', clarity: '清晰', grain: '颗粒', vignette: '暗角',
};
export const HSL_LABELS: Record<(typeof HSL_CHANNELS)[number], string> = {
  red: '红', orange: '橙', yellow: '黄', green: '绿', cyan: '青', blue: '蓝', purple: '紫', magenta: '洋红',
};
export const WHEEL_LABELS: Record<(typeof WHEELS)[number], string> = { shadows: '暗部', midtones: '中灰', highlights: '亮部', offset: '偏移' };
const COLORED: ClipType[] = [...PICTURE, 'adjustment'];
for (const k of BASIC_ADJUSTMENTS) num(COLORED, 'color', `color.${k}`, ADJUSTMENT_LABELS[k], -100, 100, 0, 1);
for (const c of HSL_CHANNELS) {
  num(COLORED, 'color', `color.hsl.${c}.hue`, `${HSL_LABELS[c]}·色相`, -100, 100, 0, 1);
  num(COLORED, 'color', `color.hsl.${c}.saturation`, `${HSL_LABELS[c]}·饱和度`, -100, 100, 0, 1);
  num(COLORED, 'color', `color.hsl.${c}.lightness`, `${HSL_LABELS[c]}·亮度`, -100, 100, 0, 1);
}
for (const w of WHEELS) {
  num(COLORED, 'color', `color.wheels.${w}.hue`, `${WHEEL_LABELS[w]}·色相`, 0, 360, 0, 1, 'degree');
  num(COLORED, 'color', `color.wheels.${w}.strength`, `${WHEEL_LABELS[w]}·强度`, 0, 100, 0, 1);
  num(COLORED, 'color', `color.wheels.${w}.luma`, `${WHEEL_LABELS[w]}·明暗`, -100, 100, 0, 1);
}
num(COLORED, 'color', 'color.lut.intensity', 'LUT 强度', 0, 1, 1, 0.01, 'percent');

num(TIMED, 'audio', 'audio.volume', '音量', 0, 10, 1, 0.01, 'volume');
bool(TIMED, 'audio', 'audio.muted', '静音', false);
num(TIMED, 'audio', 'audio.fadeInMs', '淡入时长', 0, 60000, 0, 100, 'ms', false);
num(TIMED, 'audio', 'audio.fadeOutMs', '淡出时长', 0, 60000, 0, 100, 'ms', false);
num(TIMED, 'audio', 'audio.pitch', '变调', -24, 24, 0, 1, 'number', false);
bool(TIMED, 'audio', 'audio.preservePitch', '变速保持音调', true);
bool(TIMED, 'audio', 'audio.denoise', '音频降噪', false);
bool(TIMED, 'audio', 'audio.normalize', '响度统一', false);

num(['text'], 'text', 'text.style.fontSize', '字号', 0.5, 100, 8, 0.1);
num(['text'], 'text', 'text.style.letterSpacing', '字间距', -0.5, 5, 0, 0.01);
num(['text'], 'text', 'text.style.lineHeight', '行间距', 0.5, 5, 1.25, 0.01);
num(['text'], 'text', 'text.style.curve', '弯曲', -360, 360, 0, 1, 'degree');
num(['filter'], 'filter', 'intensity', '强度', 0, 1, 1, 0.01, 'percent');
bool(ALL, 'general', 'disabled', '停用片段', false);
table.set('name', { types: ALL, group: 'general', path: 'name', label: '名称', type: 'string', default: '', animatable: false });

function fromParam(def: ParamDef, path: string, group: PropertyGroup): PropertyMeta {
  const common = { path, label: def.label, group };
  switch (def.type) {
    case 'number': return { ...common, type: 'number', min: def.min, max: def.max, step: def.step ?? (def.max - def.min) / 100, default: def.default, display: def.display ?? 'number', animatable: true };
    case 'select': return { ...common, type: 'enum', options: def.options, default: def.default, animatable: false };
    default: return { ...common, type: def.type, default: def.default, animatable: false } as PropertyMeta;
  }
}

/** 查某片段上某路径的属性定义；路径不适用于该片段时返回 undefined。 */
export function getPropertyMeta(clip: Clip, path: string, catalog?: ResourceCatalog): PropertyMeta | undefined {
  const entry = table.get(path);
  if (entry) return entry.types.includes(clip.type) ? entry : undefined;
  const parts = path.split('.');
  if (parts[0] === 'effects' && parts[2] === 'params' && parts.length === 4 && 'effects' in clip) {
    const fx = clip.effects.find((e) => e.id === parts[1]);
    const def = fx && catalog?.get(fx.resourceId)?.params?.find((p) => p.key === parts[3]);
    return def && fromParam(def, path, 'effects');
  }
  if (parts[0] === 'params' && parts.length === 2 && (clip.type === 'effect' || clip.type === 'sticker')) {
    const def = catalog?.get(clip.resourceId)?.params?.find((p) => p.key === parts[1]);
    return def && fromParam(def, path, 'params');
  }
  return undefined;
}

/** 某片段当前全部可编辑属性。未启用的可选功能（蒙版、色度抠图等）对应的属性不列出；调色属性总是列出。 */
export function listProperties(clip: Clip, catalog?: ResourceCatalog): PropertyMeta[] {
  const record = clip as unknown as Record<string, unknown>;
  const out: PropertyMeta[] = [...table.values()].filter((e) => {
    if (!e.types.includes(clip.type)) return false;
    const root = e.path.split('.')[0]!;
    if (['mask', 'chromaKey', 'cutout', 'filter'].includes(root)) return record[root] !== null;
    if (e.path.startsWith('color.lut')) return Boolean((record.color as { lut?: unknown } | null)?.lut);
    return true;
  });
  if ('effects' in clip) for (const fx of clip.effects) {
    for (const def of catalog?.get(fx.resourceId)?.params ?? []) out.push(fromParam(def, `effects.${fx.id}.params.${def.key}`, 'effects'));
  }
  if (clip.type === 'effect' || clip.type === 'sticker') {
    for (const def of catalog?.get(clip.resourceId)?.params ?? []) out.push(fromParam(def, `params.${def.key}`, 'params'));
  }
  return out;
}

/** 静态属性总表（不含资源参数），供 AI 说明和文档使用 */
export const staticProperties = (): readonly (PropertyMeta & { types: readonly ClipType[] })[] => [...table.values()];

type Bag = Record<string, unknown>;
function step(node: unknown, key: string): unknown {
  if (Array.isArray(node)) return node.find((x: { id?: string }) => x?.id === key);
  return node && typeof node === 'object' ? (node as Bag)[key] : undefined;
}
/** 读路径上的静态值；中间节点缺失时返回 undefined。数组节点按元素 id 寻址。 */
export function readPath(clip: Clip, path: string): unknown {
  let node: unknown = clip;
  for (const key of path.split('.')) node = step(node, key);
  return node;
}
/** 静态值，缺失时取属性默认值 */
export function readProperty(clip: Clip, path: string, catalog?: ResourceCatalog): number | boolean | string | undefined {
  const value = readPath(clip, path);
  if (value !== undefined && value !== null) return value as number | boolean | string;
  return getPropertyMeta(clip, path, catalog)?.default;
}

const containers: Record<string, () => unknown> = {
  color: () => ColorAdjustSchema.parse({}),
  'color.hsl': () => HslSchema.parse({}),
  'color.wheels': () => WheelsSchema.parse({}),
  'color.curves': () => CurvesSchema.parse({}),
};
/** 就地写入。调色的可空分组会自动创建；其他缺失的容器返回 false。 */
export function writePath(clip: Clip, path: string, value: unknown): boolean {
  const keys = path.split('.');
  let node: unknown = clip;
  for (let i = 0; i < keys.length - 1; i++) {
    let next = step(node, keys[i]!);
    if (next === null || next === undefined) {
      const create = containers[keys.slice(0, i + 1).join('.')];
      if (!create || !node || typeof node !== 'object') return false;
      next = create();
      (node as Bag)[keys[i]!] = next;
      next = (node as Bag)[keys[i]!];
    }
    node = next;
  }
  if (!node || typeof node !== 'object') return false;
  (node as Bag)[keys[keys.length - 1]!] = value;
  return true;
}
