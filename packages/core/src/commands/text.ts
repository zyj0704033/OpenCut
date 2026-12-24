import { z } from 'zod';
import {
  CaptionHighlightSchema, Id, Ms, ROOT, TextStylePatchSchema, TextStyleSchema, WordSchema,
  type Clip, type TextClip, type TextRun, type Word,
} from '../schema/index.ts';
import { makeClip } from '../factory.ts';
import { alignToFrame, clipEnd } from '../time.ts';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { allSequences } from './normalize.ts';
import { createTrack, placeClip, plain } from './ops.ts';
import { TextInput, checkFont, resolveStyle } from './text-input.ts';

const isText = (c: Clip): c is TextClip => c.type === 'text';

/** 改内容后保留未变部分的局部样式：按公共前后缀推算编辑区间 */
export function shiftRuns(runs: readonly TextRun[], before: string, after: string): TextRun[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const editEnd = before.length - tail, delta = after.length - before.length;
  const map = (at: number, isEnd: boolean) => (at <= head && !(isEnd && at === head && editEnd === head) ? at : at >= editEnd ? at + delta : isEnd ? after.length - tail : head);
  return runs.map((r) => ({ ...r, start: map(r.start, false), end: map(r.end, true) })).filter((r) => r.end > r.start);
}

/** 在 [start,end) 上叠加局部样式：切开重叠处并合并 */
export function applyRun(runs: readonly TextRun[], start: number, end: number, style: TextRun['style']): TextRun[] {
  const cuts = new Set([start, end]);
  for (const r of runs) { cuts.add(r.start); cuts.add(r.end); }
  const points = [...cuts].sort((a, b) => a - b);
  const out: TextRun[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!, b = points[i + 1]!;
    const existing = runs.find((r) => r.start <= a && r.end >= b);
    const merged = { ...existing?.style, ...(a >= start && b <= end ? style : {}) };
    if (!Object.keys(merged).length) continue;
    const previous = out[out.length - 1];
    if (previous && previous.end === a && JSON.stringify(previous.style) === JSON.stringify(merged)) previous.end = b;
    else out.push({ start: a, end: b, style: merged });
  }
  return out;
}

/** 新字幕的字号、换行宽度与位置。竖屏成片的底部会被平台的文案和按钮盖住，因此更大、更靠上 */
export function captionDefaults(canvas: { width: number; height: number }): { fontSize: number; maxWidth: number; y: number } {
  return canvas.height > canvas.width * 1.2 ? { fontSize: 7.5, maxWidth: 0.86, y: 0.23 } : { fontSize: 5.5, maxWidth: 0.86, y: 0.38 };
}
function captionClips(ctx: CommandContext, groupId: string): TextClip[] {
  const found = allSequences(ctx.draft).flatMap(([, s]) => s.tracks.flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text' && c.caption?.groupId === groupId)));
  return found.length ? found : ctx.fail('NOT_FOUND', `没有字幕组 ${groupId}`, 'captionGroupId');
}

export const textCommands = [
  defineCommand({
    name: 'set_text', title: '修改文字', timing: false,
    description: '修改文字内容；模板文字用 templateSlots 逐处修改。未改动部分的局部样式会保留。',
    params: z.object({ clipId: Id, content: z.string().max(5000).optional(), templateSlots: z.array(z.string()).optional(), templateId: Id.nullable().optional().describe('换用模板；null 恢复为普通文字') }),
    execute(ctx, p) {
      const clip = ctx.expect(ctx.edit(p.clipId).clip, isText, '修改文字');
      if (p.templateId === null) clip.text.template = null;
      else if (p.templateId !== undefined) {
        const template = ctx.resource('textTemplate', p.templateId, 'templateId');
        const old = clip.text.template ? plain(clip.text.template).slots : [plain(clip.text).content];
        clip.text.template = { resourceId: template.id, params: {}, slots: template.slots.map((s, i) => old[i] ?? s.default) };
      }
      if (p.templateSlots) {
        if (!clip.text.template) return ctx.fail('TYPE_MISMATCH', '该文字没有使用模板', 'templateSlots', '改用 content');
        clip.text.template.slots = clip.text.template.slots.map((s, i) => p.templateSlots![i] ?? s);
        clip.text.content = clip.text.template.slots[0] ?? clip.text.content;
      }
      if (p.content !== undefined && p.content !== clip.text.content) {
        clip.text.runs = shiftRuns(plain(clip.text.runs), clip.text.content, p.content);
        clip.text.content = p.content;
        if (clip.text.template?.slots.length) clip.text.template.slots[0] = p.content;
        if (clip.caption?.words.length) clip.caption.words = retimeWords(plain(clip.caption.words), p.content, clip.durationMs);
      }
    },
  }),
  defineCommand({
    name: 'set_text_style', title: '修改文字样式', timing: false,
    description: '修改文字样式。目标用 clipIds，或 captionGroupId 一次改整组字幕。range 只作用于部分文字（仅字体、字号、颜色、粗斜体、下划线、描边等）。presetId 套用花字。x/y/scale 调整位置大小，highlight 设置字幕逐词高亮。',
    params: z.object({
      clipIds: z.array(Id).min(1).optional(), captionGroupId: Id.optional(), style: TextStylePatchSchema.default({}), presetId: Id.optional(),
      range: z.object({ start: z.number().int().min(0), end: z.number().int().min(1) }).optional().describe('文字下标 [start, end)'),
      x: TextInput.shape.x, y: TextInput.shape.y, scale: TextInput.shape.scale, highlight: CaptionHighlightSchema.nullable().optional(),
    }),
    execute(ctx, p) {
      if ((p.clipIds === undefined) === (p.captionGroupId === undefined)) ctx.fail('INVALID_PARAMS', 'clipIds 与 captionGroupId 需且只能给一个', 'clipIds');
      const clips = p.clipIds ? p.clipIds.map((id, i) => ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isText, '文字样式', `clipIds[${i}]`)) : captionClips(ctx, p.captionGroupId!);
      if (p.style.fontId !== undefined) checkFont(ctx, p.style.fontId, 'style.fontId');
      for (const clip of clips) {
        if (p.range) {
          const end = Math.min(p.range.end, clip.text.content.length);
          if (p.range.start >= end) ctx.fail('OUT_OF_RANGE', `文字范围无效，全文长 ${clip.text.content.length}`, 'range');
          const { fontId, fontSize, color, gradient, bold, italic, underline, strikethrough, strokes } = p.style;
          const partial = Object.fromEntries(Object.entries({ fontId, fontSize, color, gradient, bold, italic, underline, strikethrough, strokes }).filter(([, v]) => v !== undefined));
          clip.text.runs = applyRun(plain(clip.text.runs), p.range.start, end, partial);
        } else {
          const before = plain(clip.text.style) as unknown as Record<string, Record<string, unknown> | null>;
          clip.text.style = resolveStyle(ctx, plain(clip.text.style), p.style, p.presetId);
          // 装饰被关掉或数值被直接改写时，它的关键帧随之作废；只改颜色则保留
          for (const path of Object.keys(clip.keyframes)) {
            const [, group, key] = /^text\.style\.(shadow|glow|background)\.(.+)$/.exec(path) ?? [];
            if (group && key && (clip.text.style as unknown as typeof before)[group]?.[key] !== before[group]?.[key]) delete clip.keyframes[path];
          }
          // 整体改动覆盖局部设置，避免「改了没反应」
          const keys = new Set(Object.keys(p.style));
          if (clip.text.runs.length && keys.size) {
            clip.text.runs = plain(clip.text.runs).map((r) => ({ ...r, style: Object.fromEntries(Object.entries(r.style).filter(([k]) => !keys.has(k))) })).filter((r) => Object.keys(r.style).length > 0);
          }
          for (const k of keys) delete clip.keyframes[`text.style.${k}`];
        }
        for (const key of ['x', 'y', 'scale'] as const) if (p[key] !== undefined) { clip.transform[key] = p[key]; delete clip.keyframes[`transform.${key}`]; }
        if (p.highlight !== undefined) {
          if (!clip.caption) return ctx.fail('TYPE_MISMATCH', `${clip.id} 不是字幕，不能设置逐词高亮`, 'highlight');
          clip.caption.highlight = p.highlight;
        }
      }
      return { updated: clips.length };
    },
  }),
  defineCommand({
    name: 'add_captions', title: '添加字幕',
    description: '批量添加对白字幕，放在同一条新文字轨上并归为一组。时间均为时间线毫秒；words 可带逐词时间用于高亮。样式缺省为底部居中白字黑边。',
    params: z.object({
      captions: z.array(z.object({ startMs: Ms, endMs: Ms, text: z.string().min(1).max(5000), words: z.array(WordSchema).optional() })).min(1).max(5000),
      style: TextStylePatchSchema.optional(), presetId: Id.optional(), y: z.number().optional().describe('垂直位置，缺省横屏靠近底部，竖屏留出平台按钮和文案的位置'), language: z.string().default('zh'),
      highlight: CaptionHighlightSchema.nullable().default(null), replaceGroupId: Id.optional().describe('先删除这组旧字幕'), sequenceId: Id.default(ROOT),
    }),
    execute(ctx, p) {
      const sequence = ctx.sequence(p.sequenceId);
      if (p.replaceGroupId !== undefined) {
        const old = new Set(captionClips(ctx, p.replaceGroupId).map((c) => c.id));
        for (const track of sequence.tracks) if (track.type === 'text' && !track.locked) track.clips = track.clips.filter((c) => !old.has(c.id));
      }
      const look = captionDefaults(ctx.draft.canvas);
      const base = TextStyleSchema.parse({ fontSize: look.fontSize, bold: true, strokes: [{ color: '#000000', width: 0.12 }], maxWidth: look.maxWidth });
      const style = resolveStyle(ctx, base, p.style, p.presetId);
      const track = createTrack(ctx, sequence, 'text');
      track.name = '字幕';
      const groupId = ctx.newId('cap');
      const sorted = [...p.captions].sort((a, b) => a.startMs - b.startMs);
      const clipIds: string[] = [];
      let cursor = 0;
      sorted.forEach((c, i) => {
        const start = Math.max(cursor, alignToFrame(c.startMs, ctx.fps));
        const limit = sorted[i + 1] ? Math.max(alignToFrame(sorted[i + 1]!.startMs, ctx.fps), start) : Infinity;
        const end = Math.max(alignToFrame(start + 1000 / ctx.fps, ctx.fps), Math.min(alignToFrame(c.endMs, ctx.fps), limit));
        if (c.endMs <= c.startMs) ctx.fail('OUT_OF_RANGE', '字幕结束时间应晚于开始时间', `captions[${i}].endMs`);
        const clip = makeClip({
          id: ctx.newId('clip'), type: 'text', startMs: start, durationMs: end - start, transform: { y: p.y ?? look.y }, text: { content: c.text, style },
          caption: { groupId, language: p.language, highlight: p.highlight, words: (c.words ?? []).map((w) => ({ text: w.text, startMs: w.startMs - start, endMs: w.endMs - start })) },
        });
        placeClip(ctx, sequence, clip, start, { trackId: track.id });
        cursor = clipEnd(clip);
        clipIds.push(clip.id);
      });
      return { captionGroupId: groupId, trackId: track.id, clipIds };
    },
  }),
  defineCommand({
    name: 'merge_captions', title: '合并字幕',
    description: '把同一轨道上的多条字幕合并为一条，时间取首尾，文字依次相连。',
    params: z.object({ clipIds: z.array(Id).min(2), separator: z.string().default('') }),
    execute(ctx, p) {
      const found = p.clipIds.map((id, i) => ({ ...ctx.edit(id, `clipIds[${i}]`), i }));
      const { track } = found[0]!;
      const clips = found.map((f) => {
        if (f.track.id !== track.id) ctx.fail('INVALID_PARAMS', '只能合并同一轨道上的字幕', `clipIds[${f.i}]`);
        return ctx.expect(f.clip, isText, '合并字幕', `clipIds[${f.i}]`);
      }).sort((a, b) => a.startMs - b.startMs);
      const first = clips[0]!, last = clips[clips.length - 1]!;
      const between = track.clips.find((c) => c.startMs > first.startMs && c.startMs < last.startMs && !p.clipIds.includes(c.id));
      if (between) ctx.fail('OVERLAP', `${between.id} 位于要合并的字幕之间`, 'clipIds', '把中间的字幕也一起合并');
      const words = clips.flatMap((c) => (c.caption?.words ?? []).map((w) => ({ text: w.text, startMs: w.startMs + c.startMs - first.startMs, endMs: w.endMs + c.startMs - first.startMs })));
      const durationMs = clipEnd(last) - first.startMs;
      first.text.content = clips.map((c) => c.text.content).join(p.separator);
      first.text.runs = [];
      first.durationMs = durationMs;
      if (first.caption) first.caption.words = words;
      const drop = new Set(clips.slice(1).map((c) => c.id));
      track.clips = track.clips.filter((c) => !drop.has(c.id));
      return { clipId: first.id };
    },
  }),
];

/** 改字后保留首尾未变的词的时间，中间改动的部分在空出的时段里按字数均分 */
export function retimeWords(old: readonly Word[], text: string, durationMs: number): Word[] {
  const fresh = evenWords(text, 0, durationMs), clean = (s: string) => s.replace(/[\s\p{P}]/gu, '').toLowerCase();
  // 识别结果的切分可能比逐字粗：按去标点后的文字对齐，只认两边都落在词边界的部分
  const take = (from: readonly Word[], to: readonly Word[], key: (w: Word) => string): [number, number] => {
    let i = 0, j = 0, a = '', b = '', matched: [number, number] = [0, 0];
    while (i < from.length || j < to.length) {
      if (i < from.length && (a.length <= b.length || j >= to.length)) a += key(from[i++]!); else b += key(to[j++]!);
      if (a === b) matched = [i, j]; else if (!a.startsWith(b) && !b.startsWith(a)) break;
    }
    return matched;
  };
  const [head, freshHead] = take(old, fresh, (w) => clean(w.text));
  const [tail, freshTail] = take(old.slice(head).reverse(), fresh.slice(freshHead).reverse(), (w) => [...clean(w.text)].reverse().join(''));
  const from = old[head - 1]?.endMs ?? 0, to = old[old.length - tail]?.startMs ?? durationMs;
  const middle = fresh.slice(freshHead, fresh.length - freshTail).map((w) => w.text).join(' ');
  return [...old.slice(0, head), ...evenWords(middle, Math.min(from, to), Math.max(from, to)), ...old.slice(old.length - tail)];
}

/** 把文字切成词并按字数均分时间：中日韩逐字，其他按空格 */
export function evenWords(text: string, startMs: number, endMs: number): { text: string; startMs: number; endMs: number }[] {
  const words: string[] = text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g) ?? [];
  // 标点不单独占时间，并入前一个词
  for (let i = words.length - 1; i > 0; i--) if (/^[\p{P}\p{S}]+$/u.test(words[i]!) && !/^[\p{Ps}\p{Pi}]/u.test(words[i]!)) words.splice(i - 1, 2, words[i - 1]! + words[i]!);
  const total = words.reduce((n, w) => n + w.length, 0) || 1;
  let done = 0;
  return words.map((w) => {
    const a = startMs + ((endMs - startMs) * done) / total; done += w.length;
    return { text: w, startMs: Math.round(a), endMs: Math.round(startMs + ((endMs - startMs) * done) / total) };
  });
}
