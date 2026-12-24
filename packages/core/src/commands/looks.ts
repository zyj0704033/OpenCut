import { z } from 'zod';
import {
  ANIMATION_SLOTS, AnimationsSchema, BASIC_ADJUSTMENTS, BeautySchema, ChromaKeySchema, Color, ColorAdjustSchema, CropSchema, CurvesSchema, CutoutSchema, EasingSchema,
  FlipSchema, Fraction, HslSchema, Id, MAX_MASKS, MaskSchema, Ms, ParamValue, ParamsSchema, SignedMs, TransformSchema, WheelsSchema,
  hasAudioProps, isFootageClip, isPictureClip, isVisualClip,
  type Clip, type Easing, type Mask, type PictureClip, type Track,
} from '../schema/index.ts';
import { defaultParams } from '../catalog/types.ts';
import { evaluateProperty } from '../evaluate.ts';
import { getPropertyMeta, listProperties, readPath, resolvePath, writePath, type PropertyMeta } from '../properties.ts';
import { alignToFrame, clipEnd } from '../time.ts';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { plain } from './ops.ts';

const ClipIds = z.array(Id).min(1);
type Patch<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<S[K] extends z.ZodDefault<infer T> ? T : S[K]> };
/** 全部字段可省略，且省略时不填默认值（partial() 会填），用于「只改给出的项」 */
const patchOf = <S extends z.ZodRawShape>(schema: z.ZodObject<S>) => z.object(Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? v.unwrap() as z.ZodType : v as z.ZodType).optional()])) as unknown as Patch<S>);

/** 查属性定义；不存在时给出可用路径 */
function propertyOf(ctx: CommandContext, clip: Clip, path: string, at: string): PropertyMeta {
  const meta = getPropertyMeta(clip, path, ctx.catalog);
  const root = path.split('.')[0]!;
  const enable: Record<string, string> = { chromaKey: 'set_chroma_key', cutout: 'set_cutout', filter: 'set_filter', stabilize: 'set_stabilization' };
  if (meta && enable[root] && root in clip && (clip as unknown as Record<string, unknown>)[root] === null) {
    ctx.fail('TYPE_MISMATCH', `片段 ${clip.id} 尚未启用 ${root}`, at, `先执行 ${enable[root]}`);
  }
  if (meta && clip.type === 'text' && path.startsWith('text.style.') && readPath(clip, path) === undefined) ctx.fail('TYPE_MISMATCH', `文字 ${clip.id} 尚未开启这项装饰`, at, '先用 set_text_style 设置 shadow、glow 或 background');
  if (meta && path === 'color.lut.intensity' && readPath(clip, 'color.lut') == null) ctx.fail('TYPE_MISMATCH', `片段 ${clip.id} 没有 LUT`, at, '先用 set_color 设置 lut');
  if (meta) return meta;
  if ((root === 'mask' || root === 'masks') && 'masks' in clip) {
    ctx.fail(clip.masks.length ? 'NOT_FOUND' : 'TYPE_MISMATCH', clip.masks.length ? `片段 ${clip.id} 没有蒙版属性 ${path}` : `片段 ${clip.id} 尚未启用蒙版`, at,
      clip.masks.length ? `写作 masks.<蒙版ID>.<属性>，现有蒙版：${clip.masks.map((m) => m.id).join(', ')}` : '先执行 set_mask 或 add_mask');
  }
  const all = listProperties(clip, ctx.catalog).map((m) => m.path);
  const near = all.filter((p) => p.startsWith(root) || p.toLowerCase().includes(path.split('.').pop()!.toLowerCase()));
  return ctx.fail('INVALID_PARAMS', `片段 ${clip.id}（${clip.type}）没有属性 ${path}`, at, `可用属性：${(near.length ? near : all).slice(0, 40).join(', ')}`);
}
function checkValue(ctx: CommandContext, meta: PropertyMeta, value: unknown, at: string): void {
  if (meta.type === 'number') {
    if (typeof value !== 'number') ctx.fail('INVALID_PARAMS', `${meta.path} 需要数字`, at);
    if (value < meta.min! || value > meta.max!) ctx.fail('OUT_OF_RANGE', `${meta.label}(${meta.path}) 取值 ${value} 超出 ${meta.min} 到 ${meta.max}`, at, `改为 ${meta.min} 到 ${meta.max} 之间的值`);
  } else if (meta.type === 'boolean') { if (typeof value !== 'boolean') ctx.fail('INVALID_PARAMS', `${meta.path} 需要布尔值`, at); }
  else if (meta.type === 'enum') { if (!meta.options!.some((o) => o.value === value)) ctx.fail('INVALID_PARAMS', `${meta.path} 取值无效`, at, `可选：${meta.options!.map((o) => o.value).join(', ')}`); }
  else if (meta.type === 'color') { if (!Color.safeParse(value).success) ctx.fail('INVALID_PARAMS', `${meta.path} 需要 #RRGGBB 颜色`, at); }
  else if (typeof value !== 'string') ctx.fail('INVALID_PARAMS', `${meta.path} 需要文本`, at);
}
function upsertKeyframe(clip: Clip, path: string, timeMs: number, value: number, easing?: Easing): void {
  const list = clip.keyframes[path] ?? (clip.keyframes[path] = []);
  const hit = list.find((k) => k.timeMs === timeMs);
  if (hit) { hit.value = value; if (easing) hit.easing = easing; return; }
  // 新关键帧默认沿用前一帧的缓动，手感连贯
  const previous = [...list].reverse().find((k) => k.timeMs < timeMs);
  list.push({ timeMs, value, easing: easing ?? (previous ? plain(previous).easing : 'linear') });
  list.sort((a, b) => a.timeMs - b.timeMs);
}
/** 时间线对齐到帧后换算为片段内时刻 */
const localAt = (ctx: CommandContext, clip: Clip, timeMs: number) => alignToFrame(clip.startMs + timeMs, ctx.fps) - clip.startMs;
const dropKeyframes = (clip: Clip, ...prefixes: string[]) => {
  for (const path of Object.keys(clip.keyframes)) if (prefixes.some((p) => path === p || path.startsWith(`${p}.`))) delete clip.keyframes[path];
};

const ATTRIBUTE_GROUPS = ['transform', 'crop', 'blend', 'mask', 'chromaKey', 'cutout', 'beauty', 'stabilize', 'color', 'filter', 'effects', 'animations', 'audio', 'speed', 'textStyle', 'background'] as const;
const GROUP_FIELDS: Record<(typeof ATTRIBUTE_GROUPS)[number], string[]> = {
  transform: ['transform', 'flip'], crop: ['crop'], blend: ['opacity', 'blendMode'], mask: ['masks'], beauty: ['beauty'], stabilize: ['stabilize'], chromaKey: ['chromaKey'], cutout: ['cutout'], color: ['color'],
  filter: ['filter'], effects: ['effects'], animations: ['animations'], audio: ['audio'], speed: [], textStyle: ['text.style'], background: ['background'],
};
const DEFAULTS: Record<string, () => unknown> = {
  transform: () => TransformSchema.parse({}), flip: () => FlipSchema.parse({}), crop: () => CropSchema.parse({}), opacity: () => 1, blendMode: () => 'normal',
  masks: () => [], beauty: () => null, stabilize: () => null, chromaKey: () => null, cutout: () => null, filter: () => null, effects: () => [], animations: () => AnimationsSchema.parse({}), background: () => null,
};

/** 可由命令给出的蒙版字段；ID 自动生成，跟随用 set_follow 设置 */
const MaskInput = patchOf(MaskSchema.omit({ id: true, follow: true }));
export function maskOf(ctx: CommandContext, clipId: string, maskId: string): { clip: PictureClip; mask: Mask } {
  const clip = ctx.expect(ctx.edit(clipId).clip, isPictureClip, '蒙版');
  const mask = clip.masks.find((m) => m.id === maskId) ?? ctx.fail('NOT_FOUND', `片段 ${clipId} 没有蒙版 ${maskId}`, 'maskId', `现有蒙版：${clip.masks.map((m) => `${m.id}(${m.resourceId})`).join(', ') || '无，先用 add_mask 添加'}`);
  return { clip, mask };
}

/** 可加转场的位置：与下一片段紧邻的画面片段 */
function transitionHost(ctx: CommandContext, id: string, path: string): { clip: PictureClip; next: Clip; track: Track } {
  const { clip, track } = ctx.edit(id, path);
  const host = ctx.expect(clip, isPictureClip, '转场', path);
  const next = track.clips[track.clips.findIndex((c) => c.id === id) + 1];
  if (!next || next.startMs !== clipEnd(host)) return ctx.fail('TYPE_MISMATCH', `${id} 之后没有紧邻的片段，无法添加转场`, path, '转场加在前一个片段上，且两片段需首尾相接');
  return { clip: host, next, track };
}

export const lookCommands = [
  // ---------- 通用属性 ----------
  defineCommand({
    name: 'set_properties', title: '修改属性', timing: false,
    description: '修改片段的任意属性，键为属性路径。常用：transform.x/y（画布边缘 ±0.5）、transform.scale、transform.rotation、opacity(0-1)、blendMode、flip.horizontal、crop.left、audio.volume(1 为原声)、audio.fadeInMs、color.brightness 等调色项(-100..100)、masks.<蒙版ID>.feather、beauty.smooth 等美颜项、filter.intensity、effects.<特效ID>.params.<参数>（蒙版和特效的 ID 可用序号代替，如 masks.0.x）、text.style.fontSize、disabled、name。全部路径可用 list_properties 查询。属性已有关键帧时：给 atMs 则在该时刻打/改关键帧，不给则清除关键帧并设为固定值。',
    params: z.object({ clipIds: ClipIds, properties: z.record(z.string(), ParamValue), atMs: Ms.optional().describe('时间线时刻，用于已有关键帧的属性') }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const { clip } = ctx.edit(id, `clipIds[${i}]`);
        for (const [given, value] of Object.entries(p.properties)) {
          const at = `properties.${given}`, path = resolvePath(clip, given);
          const meta = propertyOf(ctx, clip, path, at);
          checkValue(ctx, meta, value, at);
          if (clip.keyframes[path]?.length) {
            if (p.atMs !== undefined && typeof value === 'number') { upsertKeyframe(clip, path, localAt(ctx, clip, p.atMs - clip.startMs), value); continue; }
            delete clip.keyframes[path];
          }
          if (!writePath(clip, path, value)) ctx.fail('INVALID_PARAMS', `无法写入 ${path}`, at);
        }
        if (isPictureClip(clip) && (clip.crop.left + clip.crop.right > 0.99 || clip.crop.top + clip.crop.bottom > 0.99)) ctx.fail('OUT_OF_RANGE', '裁剪后画面为空', 'properties.crop', '左右之和、上下之和需小于 0.99');
      });
    },
  }),
  defineCommand({
    name: 'reset_properties', title: '重置属性', timing: false,
    description: '把片段的若干组属性恢复默认，并清除相关关键帧。',
    params: z.object({ clipIds: ClipIds, groups: z.array(z.enum(ATTRIBUTE_GROUPS).exclude(['speed', 'textStyle', 'audio'])).min(1) }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const { clip } = ctx.edit(id, `clipIds[${i}]`);
        for (const group of p.groups) for (const field of GROUP_FIELDS[group]) {
          if (!(field in clip)) continue;
          dropKeyframes(clip, field);
          Object.assign(clip, { [field]: field === 'color' ? (clip.type === 'adjustment' ? ColorAdjustSchema.parse({}) : null) : DEFAULTS[field]!() });
        }
      });
    },
  }),
  defineCommand({
    name: 'copy_attributes', title: '粘贴属性', timing: false,
    description: '把一个片段的若干组属性（含关键帧）复制给其他片段。对方不支持的组会跳过。',
    params: z.object({ fromClipId: Id, toClipIds: ClipIds, groups: z.array(z.enum(ATTRIBUTE_GROUPS).exclude(['speed'])).min(1) }),
    execute(ctx, p) {
      const source = plain(ctx.find(p.fromClipId, 'fromClipId').clip);
      p.toClipIds.forEach((id, i) => {
        if (id === source.id) return;
        const { clip } = ctx.edit(id, `toClipIds[${i}]`);
        for (const group of p.groups) for (const field of GROUP_FIELDS[group]) {
          if (field === 'text.style') {
            if (source.type === 'text' && clip.type === 'text') clip.text.style = source.text.style; else continue;
          } else {
            if (!(field in source) || !(field in clip)) continue;
            const value = JSON.parse(JSON.stringify((source as unknown as Record<string, unknown>)[field] ?? null)) as unknown;
            if (field === 'color' && clip.type === 'adjustment' && value === null) continue;
            Object.assign(clip, { [field]: value });
          }
          dropKeyframes(clip, field);
          const rename = new Map<string, string>();
          if (field === 'effects' && 'effects' in clip) for (const fx of clip.effects) { const old = fx.id; fx.id = ctx.newId('fx'); rename.set(old, fx.id); }
          if (field === 'masks' && 'masks' in clip) for (const m of clip.masks) { const old = m.id; m.id = ctx.newId('mask'); rename.set(old, m.id); }
          for (const [path, frames] of Object.entries(source.keyframes)) {
            if (path !== field && !path.startsWith(`${field}.`)) continue;
            const parts = path.split('.');
            if (rename.has(parts[1]!)) parts[1] = rename.get(parts[1]!)!;
            clip.keyframes[parts.join('.')] = frames.map((k) => ({ ...k }));
          }
        }
      });
    },
  }),

  // ---------- 关键帧 ----------
  defineCommand({
    name: 'add_keyframes', title: '添加关键帧', timing: false,
    description: '为片段的数值属性打关键帧。timeMs 相对片段开头；value 省略时取该时刻的当前值；easing 为到下一关键帧的缓动。同一时刻已有关键帧则更新。',
    params: z.object({ clipId: Id, keyframes: z.array(z.object({ path: z.string(), timeMs: SignedMs, value: z.number().optional(), easing: EasingSchema.optional() })).min(1) }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      p.keyframes.forEach((given, i) => {
        const at = `keyframes[${i}]`, k = { ...given, path: resolvePath(clip, given.path) };
        const meta = propertyOf(ctx, clip, k.path, `${at}.path`);
        if (!meta.animatable) ctx.fail('TYPE_MISMATCH', `${k.path} 不支持关键帧`, `${at}.path`, '仅可动画的数值属性支持');
        if (k.timeMs < 0 || k.timeMs > clip.durationMs) ctx.fail('OUT_OF_RANGE', `关键帧时刻 ${k.timeMs}ms 超出片段（0-${clip.durationMs}ms）`, `${at}.timeMs`, 'timeMs 相对片段开头，不是时间线时刻');
        const timeMs = localAt(ctx, clip, k.timeMs);
        const value = k.value ?? evaluateProperty(plain(clip), k.path, timeMs, ctx.catalog);
        checkValue(ctx, meta, value, `${at}.value`);
        if (readPath(clip, k.path) === undefined || readPath(clip, k.path) === null) writePath(clip, k.path, meta.default);
        upsertKeyframe(clip, k.path, timeMs, value, k.easing);
      });
    },
  }),
  defineCommand({
    name: 'update_keyframes', title: '调整关键帧', timing: false,
    description: '移动关键帧时间或修改其数值、缓动。timeMs 为现有关键帧时刻（相对片段开头），toMs 为新时刻。',
    params: z.object({ clipId: Id, keyframes: z.array(z.object({ path: z.string(), timeMs: SignedMs, toMs: SignedMs.optional(), value: z.number().optional(), easing: EasingSchema.optional() })).min(1) }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      const wanted = p.keyframes.map((k) => ({ ...k, path: resolvePath(clip, k.path) }));
      const picked = wanted.map((k, i) => {
        const frame = clip.keyframes[k.path]?.find((f) => f.timeMs === k.timeMs)
          ?? ctx.fail('NOT_FOUND', `${k.path} 在 ${k.timeMs}ms 没有关键帧`, `keyframes[${i}]`, `现有时刻：${clip.keyframes[k.path]?.map((f) => f.timeMs).join(', ') || '无'}`);
        if (k.value !== undefined) checkValue(ctx, propertyOf(ctx, clip, k.path, `keyframes[${i}].path`), k.value, `keyframes[${i}].value`);
        return { k, frame };
      });
      for (const { k, frame } of picked) {
        if (k.value !== undefined) frame.value = k.value;
        if (k.easing !== undefined) frame.easing = k.easing;
        if (k.toMs !== undefined) frame.timeMs = localAt(ctx, clip, k.toMs);
      }
      const moved = new Set(picked.map((x) => x.frame));
      for (const path of new Set(wanted.map((k) => k.path))) {
        const byTime = new Map<number, (typeof picked)[number]['frame']>();
        // 移到已有关键帧上时，被移动的一方保留
        for (const f of clip.keyframes[path]!) if (!moved.has(f)) byTime.set(f.timeMs, f);
        for (const f of clip.keyframes[path]!) if (moved.has(f)) byTime.set(f.timeMs, f);
        clip.keyframes[path] = [...byTime.values()].map(plain).sort((a, b) => a.timeMs - b.timeMs);
      }
    },
  }),
  defineCommand({
    name: 'remove_keyframes', title: '删除关键帧', timing: false,
    description: '删除关键帧。不给 path 表示全部属性，不给 timeMs 表示该属性的全部关键帧。某属性的关键帧删光后，保留最后被删的那一帧的数值。',
    params: z.object({ clipId: Id, path: z.string().optional(), timeMs: SignedMs.optional() }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      let count = 0;
      for (const path of p.path === undefined ? Object.keys(clip.keyframes) : [resolvePath(clip, p.path)]) {
        const frames = clip.keyframes[path];
        if (!frames) continue;
        const kept = frames.filter((k) => p.timeMs !== undefined && k.timeMs !== p.timeMs);
        count += frames.length - kept.length;
        if (kept.length) clip.keyframes[path] = kept;
        else {
          writePath(clip, path, (p.timeMs === undefined ? frames[0]! : frames.find((k) => k.timeMs === p.timeMs)!).value);
          delete clip.keyframes[path];
        }
      }
      if (!count) ctx.fail('NOT_FOUND', '没有符合条件的关键帧', p.path === undefined ? 'clipId' : 'path', `有关键帧的属性：${Object.keys(clip.keyframes).join(', ') || '无'}`);
      return { removed: count };
    },
  }),

  // ---------- 滤镜、调色、蒙版、抠像 ----------
  defineCommand({
    name: 'set_filter', title: '设置滤镜', timing: false,
    description: '给片段设置滤镜，替换已有滤镜；resourceId 传 null 移除。',
    params: z.object({ clipIds: ClipIds, resourceId: Id.nullable(), intensity: Fraction.default(1) }),
    execute(ctx, p) {
      if (p.resourceId !== null) ctx.resource('filter', p.resourceId);
      p.clipIds.forEach((id, i) => {
        const { clip } = ctx.edit(id, `clipIds[${i}]`);
        if (clip.type === 'filter' && p.resourceId !== null) { clip.resourceId = p.resourceId; clip.intensity = p.intensity; return; }
        const target = ctx.expect(clip, isPictureClip, '滤镜', `clipIds[${i}]`);
        target.filter = p.resourceId === null ? null : { resourceId: p.resourceId, intensity: p.intensity };
        if (!target.filter) dropKeyframes(target, 'filter');
      });
    },
  }),
  defineCommand({
    name: 'set_color', title: '调色', timing: false,
    description: '调节片段或调节层的颜色。basic 为基础项（-100..100）；hsl 按 8 个颜色分别调色相/饱和度/亮度；curves 为亮度与 RGB 曲线（控制点 0..1）；wheels 为暗部/中灰/亮部/偏移色轮；lut 引用 LUT 素材。只改给出的部分，传 null 清除该部分。',
    params: z.object({
      clipIds: ClipIds, basic: z.partialRecord(z.enum(BASIC_ADJUSTMENTS), z.number().min(-100).max(100)).optional(),
      hsl: HslSchema.nullable().optional(), curves: CurvesSchema.nullable().optional(), wheels: WheelsSchema.nullable().optional(),
      lut: z.object({ assetId: Id, intensity: Fraction.default(1) }).nullable().optional(),
    }),
    execute(ctx, p) {
      if (p.lut && ctx.asset(p.lut.assetId, 'lut.assetId').type !== 'lut') ctx.fail('TYPE_MISMATCH', '需要 LUT 类型的素材', 'lut.assetId');
      p.clipIds.forEach((id, i) => {
        const { clip } = ctx.edit(id, `clipIds[${i}]`);
        if (!('color' in clip)) return ctx.fail('TYPE_MISMATCH', `${id} 不支持调色`, `clipIds[${i}]`);
        const next = clip.color ? { ...plain(clip.color) } : ColorAdjustSchema.parse({});
        for (const [k, v] of Object.entries(p.basic ?? {})) { next[k as (typeof BASIC_ADJUSTMENTS)[number]] = v!; dropKeyframes(clip, `color.${k}`); }
        for (const key of ['hsl', 'curves', 'wheels', 'lut'] as const) if (p[key] !== undefined) { Object.assign(next, { [key]: p[key] }); dropKeyframes(clip, `color.${key}`); }
        clip.color = next;
      });
    },
  }),
  defineCommand({
    name: 'set_mask', title: '设置蒙版', timing: false,
    description: '让片段只用一个蒙版：没有则添加，已有则修改第一个（换形状时大小恢复默认，其余保留）并移除其余；mask 传 null 移除全部。resourceId 为 kind=mask 的形状。位置与尺寸相对片段画面，feather 羽化，invert 反转。需要多个形状组合时用 add_mask。返回各片段的蒙版 ID；之后可用 masks.<蒙版ID>.x 或 masks.0.x 改值、打关键帧。',
    params: z.object({ clipIds: ClipIds, mask: MaskInput.required({ resourceId: true }).nullable() }),
    execute(ctx, p) {
      const resource = p.mask && ctx.resource('mask', p.mask.resourceId, 'mask.resourceId');
      return {
        maskIds: p.clipIds.flatMap((id, i) => {
          const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isPictureClip, '蒙版', `clipIds[${i}]`), first = clip.masks[0];
          for (const m of clip.masks) if (!p.mask || m !== first) dropKeyframes(clip, `masks.${m.id}`);
          clip.masks = p.mask ? [MaskSchema.parse({ ...(first ? plain(first) : { id: ctx.newId('mask') }), ...(first?.resourceId === p.mask.resourceId ? {} : { width: 0.5, height: 0.5, ...resource?.defaults }), ...p.mask, mode: p.mask.mode ?? 'add' })] : [];
          return clip.masks.map((m) => m.id);
        }),
      };
    },
  }),
  defineCommand({
    name: 'add_mask', title: '添加蒙版', timing: false,
    description: `在已有蒙版之上再加一个，最多 ${MAX_MASKS} 个，按顺序合并。mode：add 与已有区域相加（并集）；subtract 从已有区域挖掉；intersect 只留重叠部分；exclude 去掉重叠部分。例：先加圆形，再用 subtract 加一个小圆得到圆环。`,
    params: z.object({ clipIds: ClipIds, mask: MaskInput.required({ resourceId: true }), index: z.number().int().min(0).optional().describe('插入到第几个，缺省放在最后') }),
    execute(ctx, p) {
      const resource = ctx.resource('mask', p.mask.resourceId, 'mask.resourceId');
      return {
        maskIds: p.clipIds.map((id, i) => {
          const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isPictureClip, '蒙版', `clipIds[${i}]`);
          if (clip.masks.length >= MAX_MASKS) ctx.fail('OUT_OF_RANGE', `每个片段最多 ${MAX_MASKS} 个蒙版`, `clipIds[${i}]`, '先用 remove_mask 移除不需要的');
          const mask = MaskSchema.parse({ id: ctx.newId('mask'), ...resource.defaults, ...p.mask });
          clip.masks.splice(p.index ?? clip.masks.length, 0, mask);
          return mask.id;
        }),
      };
    },
  }),
  defineCommand({
    name: 'update_mask', title: '调整蒙版', timing: false,
    description: '修改某个蒙版的形状、合并方式、名称、启用状态或几何，只改给出的字段；index 调整它在合并顺序中的位置。改过的数值若有关键帧会一并清除，要保留关键帧请用 set_properties 的 atMs。',
    params: z.object({ clipId: Id, maskId: Id, mask: MaskInput.default({}), index: z.number().int().min(0).optional() }),
    execute(ctx, p) {
      const { clip, mask } = maskOf(ctx, p.clipId, p.maskId);
      if (p.mask.resourceId !== undefined) ctx.resource('mask', p.mask.resourceId, 'mask.resourceId');
      for (const [key, value] of Object.entries(p.mask)) if (value !== undefined) { Object.assign(mask, { [key]: value }); dropKeyframes(clip, `masks.${mask.id}.${key}`); }
      if (p.index !== undefined) { const [moved] = clip.masks.splice(clip.masks.findIndex((m) => m.id === mask.id), 1); clip.masks.splice(p.index, 0, moved!); }
    },
  }),
  defineCommand({
    name: 'remove_mask', title: '移除蒙版', timing: false,
    description: '移除某个蒙版及其关键帧。',
    params: z.object({ clipId: Id, maskId: Id }),
    execute(ctx, p) {
      const { clip, mask } = maskOf(ctx, p.clipId, p.maskId), { id } = mask;
      dropKeyframes(clip, `masks.${id}`);
      clip.masks = clip.masks.filter((m) => m.id !== id);
    },
  }),
  defineCommand({
    name: 'set_chroma_key', title: '色度抠图', timing: false,
    description: '抠掉画面中的某种颜色（绿幕等）。chromaKey 传 null 关闭。',
    params: z.object({ clipIds: ClipIds, chromaKey: ChromaKeySchema.nullable() }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isPictureClip, '色度抠图', `clipIds[${i}]`);
        clip.chromaKey = p.chromaKey;
        if (!p.chromaKey) dropKeyframes(clip, 'chromaKey');
      });
    },
  }),
  defineCommand({
    name: 'set_cutout', title: '智能抠像', timing: false,
    description: '自动识别人像或主体并去除背景，可加描边。cutout 传 null 关闭。',
    params: z.object({ clipIds: ClipIds, cutout: CutoutSchema.nullable() }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isPictureClip, '智能抠像', `clipIds[${i}]`);
        clip.cutout = p.cutout;
        if (!p.cutout) dropKeyframes(clip, 'cutout');
      });
    },
  }),

  defineCommand({
    name: 'set_beauty', title: '美颜', timing: false,
    description: '美化视频或图片中的人脸，自动识别所有人脸，没有人脸则无变化。各项 0 为不变，1 为最强，只改给出的项：smooth 磨皮、brighten 美白、rosy 红润、brightEyes 亮眼、whitenTeeth 白牙、slimFace 瘦脸、bigEyes 大眼、slimNose 瘦鼻；chin 下巴（负为缩短，正为拉长）、mouth 嘴型（负为缩小，正为放大）取 -1 到 1。自然的效果通常在 0.2 到 0.5。beauty 传 null 关闭。各项也可用 beauty.<项> 打关键帧。',
    params: z.object({ clipIds: ClipIds, beauty: patchOf(BeautySchema).nullable() }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isFootageClip, '美颜', `clipIds[${i}]`);
        if (!p.beauty) { clip.beauty = null; dropKeyframes(clip, 'beauty'); return; }
        for (const key of Object.keys(p.beauty)) dropKeyframes(clip, `beauty.${key}`);
        clip.beauty = BeautySchema.parse({ ...(clip.beauty ? plain(clip.beauty) : {}), ...p.beauty });
      });
    },
  }),

  // ---------- 特效 ----------
  defineCommand({
    name: 'add_effect', title: '添加片段特效', timing: false,
    description: '把特效挂到片段上，只影响该片段。可叠加多个，按添加顺序作用。',
    params: z.object({ clipIds: ClipIds, resourceId: Id, params: ParamsSchema.default({}) }),
    execute(ctx, p) {
      const resource = ctx.resource('effect', p.resourceId);
      const params = { ...defaultParams(resource), ...ctx.params(resource.params, p.params) };
      return {
        effectIds: p.clipIds.map((id, i) => {
          const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isPictureClip, '特效', `clipIds[${i}]`);
          const effectId = ctx.newId('fx');
          clip.effects.push({ id: effectId, resourceId: resource.id, enabled: true, params: { ...params } });
          return effectId;
        }),
      };
    },
  }),
  defineCommand({
    name: 'update_effect', title: '调整特效', timing: false,
    description: '修改特效参数或启用状态。effectId 为片段特效 ID（fx_x）；特效轨上的片段传其 clipId，并可用 resourceId 换成别的特效。index 调整片段特效的顺序。',
    params: z.object({ clipId: Id, effectId: Id.optional(), params: ParamsSchema.default({}), enabled: z.boolean().optional(), index: z.number().int().min(0).optional(), resourceId: Id.optional() }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      let target: { resourceId: string; params: Record<string, number | string | boolean> };
      if (clip.type === 'effect' || clip.type === 'sticker') target = clip;
      else {
        const host = ctx.expect(clip, isPictureClip, '特效');
        const at = host.effects.findIndex((e) => e.id === p.effectId);
        if (at < 0) return ctx.fail('NOT_FOUND', `片段 ${clip.id} 没有特效 ${p.effectId ?? ''}`, 'effectId', `现有特效：${host.effects.map((e) => `${e.id}(${e.resourceId})`).join(', ') || '无'}`);
        const fx = host.effects[at]!;
        if (p.enabled !== undefined) fx.enabled = p.enabled;
        if (p.index !== undefined) { const [moved] = host.effects.splice(at, 1); host.effects.splice(p.index, 0, moved!); }
        target = host.effects.find((e) => e.id === p.effectId)!;
      }
      const kind = clip.type === 'sticker' ? 'sticker' : 'effect';
      const resource = ctx.resource(kind, p.resourceId ?? target.resourceId);
      if (p.resourceId !== undefined && p.resourceId !== target.resourceId) { target.resourceId = p.resourceId; target.params = defaultParams(resource); dropKeyframes(clip, p.effectId ? `effects.${p.effectId}` : 'params'); }
      Object.assign(target.params, ctx.params(resource.params, p.params));
    },
  }),
  defineCommand({
    name: 'remove_effect', title: '移除片段特效', timing: false,
    description: '移除片段上的特效；不给 effectId 则全部移除。',
    params: z.object({ clipId: Id, effectId: Id.optional() }),
    execute(ctx, p) {
      const clip = ctx.expect(ctx.edit(p.clipId).clip, isPictureClip, '特效');
      if (p.effectId !== undefined && !clip.effects.some((e) => e.id === p.effectId)) ctx.fail('NOT_FOUND', `没有特效 ${p.effectId}`, 'effectId');
      for (const fx of clip.effects) if (p.effectId === undefined || fx.id === p.effectId) dropKeyframes(clip, `effects.${fx.id}`);
      clip.effects = p.effectId === undefined ? [] : clip.effects.filter((e) => e.id !== p.effectId);
    },
  }),

  // ---------- 动画、转场 ----------
  defineCommand({
    name: 'set_animation', title: '设置动画', timing: false,
    description: '设置入场(in)、出场(out)或循环/组合(loop)动画，替换该位置已有动画；resourceId 传 null 移除。文字用 target=text 的动画，其他画面片段用 target=picture 的动画。片段与相邻片段之间有转场时，该侧的入场或出场动画不播放，由转场代替。',
    params: z.object({ clipIds: ClipIds, slot: z.enum(ANIMATION_SLOTS), resourceId: Id.nullable(), durationMs: Ms.min(1).optional(), params: ParamsSchema.default({}) }),
    execute(ctx, p) {
      const resource = p.resourceId === null ? null : ctx.resource('animation', p.resourceId);
      if (resource && resource.slot !== p.slot) ctx.fail('TYPE_MISMATCH', `${resource.id} 是 ${resource.slot} 动画，不能用于 ${p.slot}`, 'resourceId', `用 search_resources 查找 slot=${p.slot} 的动画`);
      p.clipIds.forEach((id, i) => {
        const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isVisualClip, '动画', `clipIds[${i}]`);
        const target = clip.type === 'text' ? 'text' : 'picture';
        if (resource && resource.target !== target) ctx.fail('TYPE_MISMATCH', `${resource.id} 不适用于${clip.type === 'text' ? '文字' : '画面'}片段`, 'resourceId', `选择 target=${target} 的动画`);
        clip.animations[p.slot] = resource && {
          resourceId: resource.id, durationMs: Math.min(p.durationMs ?? resource.defaultDurationMs, clip.durationMs),
          params: { ...defaultParams(resource), ...ctx.params(resource.params, p.params) },
        };
      });
    },
  }),
  defineCommand({
    name: 'add_transition', title: '添加转场',
    description: '在片段与其后紧邻片段之间加转场，替换已有转场。clipIds 传前一个片段；all=true 应用到主轨所有衔接处。转场以剪切点为中心，不改变总时长，时长上限为两侧较短片段的长度。两段原声默认在转场期间交叉淡化，audioCrossfade=false 则在剪切点直接切换。转场期间紧邻一侧的入场、出场动画不播放。',
    params: z.object({ clipIds: z.array(Id).default([]), all: z.boolean().default(false), resourceId: Id, durationMs: Ms.min(1).optional(), params: ParamsSchema.default({}), audioCrossfade: z.boolean().optional().describe('缺省 true；替换已有转场时缺省沿用原设置') }),
    execute(ctx, p) {
      const resource = ctx.resource('transition', p.resourceId);
      let ids = p.clipIds;
      if (p.all) {
        const main = ctx.draft.tracks.find((t) => t.main)!;
        ids = main.clips.filter((c, i) => main.clips[i + 1]?.startMs === clipEnd(c)).map((c) => c.id);
        if (!ids.length) ctx.fail('NO_CHANGE', '主轨没有可加转场的衔接处', 'all');
      } else if (!ids.length) ctx.fail('INVALID_PARAMS', '需要 clipIds 或 all=true', 'clipIds');
      const params = { ...defaultParams(resource), ...ctx.params(resource.params, p.params) };
      return {
        transitions: ids.map((id, i) => {
          const { clip, next } = transitionHost(ctx, id, `clipIds[${i}]`);
          const durationMs = Math.min(p.durationMs ?? resource.defaultDurationMs, clip.durationMs, next.durationMs);
          const transition = { id: clip.transition?.id ?? ctx.newId('tr'), resourceId: resource.id, durationMs, params: { ...params }, audioCrossfade: p.audioCrossfade ?? clip.transition?.audioCrossfade ?? true };
          clip.transition = transition;
          return { transitionId: transition.id, clipId: id, durationMs };
        }),
      };
    },
  }),
  defineCommand({
    name: 'update_transition', title: '调整转场',
    description: '修改转场的时长、参数或原声是否交叉淡化。clipId 为转场前一个片段。',
    params: z.object({ clipId: Id, durationMs: Ms.min(1).optional(), params: ParamsSchema.default({}), audioCrossfade: z.boolean().optional() }),
    execute(ctx, p) {
      const { clip, next } = transitionHost(ctx, p.clipId, 'clipId');
      if (!clip.transition) return ctx.fail('NOT_FOUND', `${p.clipId} 上没有转场`, 'clipId', '用 add_transition 添加');
      if (p.durationMs !== undefined) clip.transition.durationMs = Math.min(p.durationMs, clip.durationMs, next.durationMs);
      Object.assign(clip.transition.params, ctx.params(ctx.resource('transition', clip.transition.resourceId).params, p.params));
      if (p.audioCrossfade !== undefined) clip.transition.audioCrossfade = p.audioCrossfade;
      return { durationMs: clip.transition.durationMs };
    },
  }),
  defineCommand({
    name: 'remove_transitions', title: '删除转场', timing: false,
    description: '删除片段之后的转场；all=true 删除主轨全部转场。',
    params: z.object({ clipIds: z.array(Id).default([]), all: z.boolean().default(false) }),
    execute(ctx, p) {
      const clips = p.all ? ctx.draft.tracks.find((t) => t.main)!.clips : p.clipIds.map((id, i) => ctx.edit(id, `clipIds[${i}]`).clip);
      for (const clip of clips) if (isPictureClip(clip)) clip.transition = null;
    },
  }),

  // ---------- 声音 ----------
  defineCommand({
    name: 'set_voice_effect', title: '变声', timing: false,
    description: '给片段的声音加变声效果（kind=voiceEffect）；resourceId 传 null 移除。',
    params: z.object({ clipIds: ClipIds, resourceId: Id.nullable(), params: ParamsSchema.default({}) }),
    execute(ctx, p) {
      const resource = p.resourceId === null ? null : ctx.resource('voiceEffect', p.resourceId);
      p.clipIds.forEach((id, i) => {
        const clip = ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, hasAudioProps, '变声', `clipIds[${i}]`);
        clip.audio.voiceEffect = resource && { resourceId: resource.id, params: { ...defaultParams(resource), ...ctx.params(resource.params, p.params) } };
      });
    },
  }),
];
