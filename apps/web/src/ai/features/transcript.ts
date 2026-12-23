import { call, type Asset, type RawCall } from '@opencut/core';
import { services } from '@/app/services.ts';
import type { JobContext } from '../jobs.ts';
import { mergeSpans, type Span } from '../lib/spans.ts';
import type { Segment } from '../lib/words.ts';
import type { AsrModel } from '../models/registry.ts';
import { callAi } from '../worker/client.ts';
import { cacheKey, readCache, writeCache } from './common.ts';

export interface Transcript { language: string; segments: Segment[] }
interface Covered { spans: Span[]; language: string; segments: Segment[] }
export interface TranscribeOptions { model: AsrModel['id']; /** null 自动判断 */ language: string | null; verbatim?: boolean; onPartial?: (segments: Segment[]) => void; /** 在整个任务中的进度区间 */ from?: number; to?: number }

const MARGIN = 300;
/** 识别素材中用到的区间。识别过的部分直接取缓存，只补没有识别过的 */
export async function transcribeAsset(asset: Asset, wanted: readonly Span[], job: JobContext, o: TranscribeOptions): Promise<Transcript> {
  const key = cacheKey('asr2', asset, o.model, o.language, Boolean(o.verbatim));
  const known = (await readCache<Covered>(key)) ?? { spans: [], language: o.language ?? '', segments: [] };
  const limit = asset.durationMs || Infinity;
  const missing = subtract(mergeSpans(wanted, 4000), known.spans).map((s) => ({ startMs: Math.max(0, s.startMs - MARGIN), endMs: Math.min(limit, s.endMs + MARGIN) })).filter((s) => s.endMs - s.startMs > 200);
  const { from = 0, to = 1 } = o, total = missing.reduce((n, s) => n + s.endMs - s.startMs, 0);
  let done = 0, { segments, language } = known;
  for (const span of missing) {
    job.update('读取声音', from);
    const pcm = await services().media.decodeAudio(asset, { sampleRate: 16000, mono: true, fromMs: span.startMs, toMs: span.endMs });
    job.signal.throwIfAborted();
    if (!pcm) continue;
    const range = (n: number) => from + ((to - from) * n) / total;
    const shift = (list: Segment[]) => list.map((s) => ({ ...s, startMs: s.startMs + span.startMs, endMs: s.endMs + span.startMs, words: s.words.map((w) => ({ ...w, startMs: w.startMs + span.startMs, endMs: w.endMs + span.startMs })) }));
    const progress = job.worker(`识别「${asset.name}」`, range(done), range(done + span.endMs - span.startMs));
    const samples = pcm.channels[0]!;
    const r = await callAi('transcribe', { samples, model: o.model, language: o.language ?? (language || null), ...(o.verbatim ? { verbatim: true } : {}) }, {
      signal: job.signal, transfer: [samples.buffer], onProgress: (p) => { progress(p); if (p.partial?.length) o.onPartial?.(shift(p.partial)); },
    });
    language = r.language;
    const fresh = shift(r.segments), outside = segments.filter((s) => s.endMs <= span.startMs || s.startMs >= span.endMs);
    segments = [...outside, ...fresh].sort((a, b) => a.startMs - b.startMs);
    done += span.endMs - span.startMs;
    known.spans = mergeSpans([...known.spans, span], 1);
    await writeCache(key, { spans: known.spans, language, segments } satisfies Covered);
  }
  return { language: language || 'zh', segments: segments.filter((s) => wanted.some((w) => s.endMs > w.startMs && s.startMs < w.endMs)) };
}

export function subtract(spans: readonly Span[], holes: readonly Span[]): Span[] {
  let left = spans.map((s) => ({ ...s }));
  for (const h of holes) left = left.flatMap((s) => (h.endMs <= s.startMs || h.startMs >= s.endMs ? [s] : [{ startMs: s.startMs, endMs: h.startMs }, { startMs: h.endMs, endMs: s.endMs }].filter((x) => x.endMs - x.startMs > 0)));
  return left;
}
/** 把文稿写进素材分析，AI 助手据此理解内容 */
export function transcriptCall(asset: Asset, t: Transcript): RawCall {
  const spans = t.segments.map((s) => ({ startMs: s.startMs, endMs: s.endMs }));
  const kept = (asset.analysis?.transcript ?? []).filter((s) => !spans.some((x) => x.endMs > s.startMs && x.startMs < s.endMs));
  return call('set_asset_analysis', { assetId: asset.id, analysis: { language: t.language, transcript: [...kept, ...t.segments].sort((a, b) => a.startMs - b.startMs) } });
}
