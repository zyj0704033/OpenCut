#!/usr/bin/env node
/**
 * 按说了什么来剪：只留下提到关键词的句子，其余剪掉，并配上字幕。
 *
 *   node packages/cli/examples/cut-by-transcript.mjs 访谈.opencut 价格 优惠
 *
 * 文稿来自素材自带的逐字稿：先在界面里对素材做一次「智能字幕」，再用「导出工程」得到 .opencut 文件。
 * 改完后在界面里导入即可继续编辑；不满意用 npx opencut undo 访谈.opencut 撤销。
 */
import { applyToFile, readDraft } from '@opencut/cli';
import { ROOT, getSequence, sequenceDuration, timelineSpeech } from '@opencut/core';

const [file, ...keywords] = process.argv.slice(2);
if (!file || !keywords.length) { console.error('用法：cut-by-transcript.mjs <草稿> <关键词...>'); process.exit(2); }

const draft = await readDraft(file), { lines } = timelineSpeech(draft), total = sequenceDuration(getSequence(draft, ROOT));
const keep = lines.filter((line) => keywords.some((word) => line.text.includes(word)));
if (!keep.length) { console.error(lines.length ? '没有句子提到这些关键词' : '素材还没有逐字稿，请先在界面里识别字幕'); process.exit(1); }

// 每句前后留 120 毫秒气口，其余的时间段全部剪掉
const ranges = [];
let cursor = 0;
for (const line of keep) {
  const from = Math.max(cursor, line.startMs - 120);
  if (from > cursor) ranges.push({ startMs: cursor, endMs: from });
  cursor = Math.min(total, line.endMs + 120);
}
if (cursor < total) ranges.push({ startMs: cursor, endMs: total });

// 先加字幕再剪，字幕会跟着画面一起移动
const result = await applyToFile(file, [
  { name: 'add_captions', params: { captions: keep.map(({ startMs, endMs, text, words }) => ({ startMs, endMs, text, words })) } },
  ...(ranges.length ? [{ name: 'delete_ranges', params: { ranges } }] : []),
], { label: `只留提到「${keywords.join('、')}」的部分` });

if (!result.ok) { console.error(result.error); process.exit(1); }
const after = sequenceDuration(getSequence(result.draft, ROOT));
console.log(`留下 ${keep.length} 句，${(total / 1000).toFixed(1)} 秒 → ${(after / 1000).toFixed(1)} 秒`);
