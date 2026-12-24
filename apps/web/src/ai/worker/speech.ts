import { AutoProcessor, AutoTokenizer, Tensor, WhisperForConditionalGeneration } from '@huggingface/transformers';
import { packSpeech, speechSpans } from '../lib/spans.ts';
import { continuesWord, fullWidthPunctuation, isCjk, joinWords, normalizeText } from '../lib/words.ts';
import { MODELS } from '../models/registry.ts';
import type { AiParams, AiResult } from './protocol.ts';
import { hasGpu, ort, type Runtime } from './runtime.ts';
import type { Segment, Span, TimedWord } from './types.ts';

const RATE = 16000, FRAME = 512, CONTEXT = 64;

export async function detectSpeech(rt: Runtime, { samples }: AiParams<'detectSpeech'>): Promise<AiResult<'detectSpeech'>> {
  const session = await rt.session('vad');
  const count = Math.ceil(samples.length / FRAME), probabilities = new Float32Array(count), frame = new Float32Array(CONTEXT + FRAME);
  let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  const sr = new ort.Tensor('int64', BigInt64Array.of(BigInt(RATE)), []);
  for (let i = 0; i < count; i++) {
    if (i % 200 === 0) rt.progress(i / count);
    const from = i * FRAME;
    frame.fill(0);
    if (from) frame.set(samples.subarray(from - CONTEXT, from));
    frame.set(samples.subarray(from, from + FRAME), CONTEXT);
    const out = await session.run({ input: new ort.Tensor('float32', frame, [1, CONTEXT + FRAME]), state, sr });
    probabilities[i] = (out.output!.data as Float32Array)[0]!;
    state = out.stateN as typeof state;
  }
  return speechSpans(probabilities, (FRAME / RATE) * 1000, (samples.length / RATE) * 1000);
}

interface Whisper {
  model: WhisperForConditionalGeneration;
  processor: (audio: Float32Array) => Promise<{ input_features: Tensor }>;
  tokenizer: { encode(text: string, options?: { add_special_tokens?: boolean }): number[]; combineTokensIntoWords(tokens: number[], language: string): [string[], number[][], number[][]] };
  config: { decoder_start_token_id: number; no_timestamps_token_id: number; eos_token_id: number | number[]; lang_to_id: Record<string, number>; task_to_id: Record<string, number> };
}
function loadWhisper(rt: Runtime, id: AiParams<'transcribe'>['model']): Promise<Whisper> {
  return rt.once(`whisper:${id}`, async () => {
    const info = MODELS[id], gpu = 'gpu' in info;
    if (gpu && !(await hasGpu())) throw new Error('高精度模型需要显卡加速，当前浏览器或设备不支持，请改用「均衡」');
    await rt.ensure([id]);
    rt.useTransformers();
    const options = gpu ? ({ dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' }, device: 'webgpu' } as const) : ({ dtype: 'q8', device: 'wasm' } as const);
    const [model, processor, tokenizer] = await Promise.all([
      WhisperForConditionalGeneration.from_pretrained(info.repo, options), AutoProcessor.from_pretrained(info.repo), AutoTokenizer.from_pretrained(info.repo),
    ]);
    return { model, processor, tokenizer, config: (model as unknown as { generation_config: Whisper['config'] }).generation_config } as unknown as Whisper;
  });
}

/** 只解码一步，从语言标记的概率中选最可能的 */
async function detectLanguage(w: Whisper, features: Tensor): Promise<string> {
  const { logits } = (await (w.model as unknown as (p: object) => Promise<{ logits: Tensor }>)({ input_features: features, decoder_input_ids: new Tensor('int64', BigInt64Array.of(BigInt(w.config.decoder_start_token_id)), [1, 1]) }));
  const data = logits.data as Float32Array;
  let best = 'zh', top = -Infinity;
  for (const [token, id] of Object.entries(w.config.lang_to_id)) if (data[id]! > top) { top = data[id]!; best = token.slice(2, -2); }
  return best;
}

/** 提示语让输出为简体并带标点；verbatim 时用口语化的提示，模型会更倾向保留语气词 */
const PROMPTS: Record<string, { normal: string; verbatim: string }> = {
  zh: { normal: '以下是普通话的句子，使用简体中文和标点。', verbatim: '嗯，那个，呃，我们，我们今天，就是说，这个，啊，然后呢，讲一下。' },
  en: { normal: 'Hello, welcome.', verbatim: 'Umm, let me think like, hmm... Okay, uh, here is, here is what I\'m, like, thinking.' },
};

export async function transcribe(rt: Runtime, p: AiParams<'transcribe'>): Promise<AiResult<'transcribe'>> {
  const { samples } = p, totalMs = (samples.length / RATE) * 1000;
  const spans = await detectSpeech(rt, { samples });
  if (!spans.length) return { language: p.language ?? 'zh', segments: [] };
  const w = await loadWhisper(rt, p.model);
  const energy = (ms: number) => { let s = 0; const a = Math.round((ms * RATE) / 1000); for (let i = a; i < Math.min(samples.length, a + 480); i++) s += samples[i]! ** 2; return s; };
  const quietest = (from: number, to: number) => { let best = from, low = Infinity; for (let t = from; t < to; t += 30) { const e = energy(t); if (e < low) { low = e; best = t; } } return best; };
  const windows = packSpeech(spans, 28_000, quietest);
  const slice = (s: Span) => samples.slice(Math.round((s.startMs * RATE) / 1000), Math.round((Math.min(s.endMs, totalMs) * RATE) / 1000));

  let language = p.language;
  const segments: Segment[] = [];
  const spoken = windows.reduce((n, s) => n + s.endMs - s.startMs, 0);
  let done = 0;
  for (const window of windows) {
    rt.progress(done / spoken, { partial: segments });
    const audio = slice(window), { input_features: features } = await w.processor(audio);
    language ??= await detectLanguage(w, features);
    const found = await decode(w, features, audio.length, language, p.verbatim ?? false);
    segments.push(...found.map((s) => shift(s, window, spans)).filter((s) => s.text));
    done += window.endMs - window.startMs;
  }
  rt.progress(1, { partial: segments });
  return { language: language ?? 'zh', segments };
}

async function decode(w: Whisper, input_features: Tensor, length: number, language: string, verbatim: boolean): Promise<Segment[]> {
  const { config, tokenizer } = w, begin = config.no_timestamps_token_id + 1;
  const prompt = PROMPTS[language]?.[verbatim ? 'verbatim' : 'normal'];
  const init = [config.decoder_start_token_id, config.lang_to_id[`<|${language}|>`] ?? config.lang_to_id['<|zh|>']!, config.task_to_id.transcribe!];
  const run = async (ids: number[]) => {
    const out = (await (w.model as unknown as { generate(p: object): Promise<{ sequences: Tensor; token_timestamps: Tensor }> }).generate({
      inputs: input_features, decoder_input_ids: ids, language, task: 'transcribe', return_timestamps: true, return_token_timestamps: true, num_frames: Math.floor(length / 160),
    }));
    return { tokens: (out.sequences.tolist() as bigint[][])[0]!.map(Number).slice(ids.length), times: (out.token_timestamps.tolist() as number[][])[0]!.slice(ids.length) };
  };
  // no_timestamps 之前依次是：… startofprev nospeech notimestamps
  let raw = await run(prompt ? [config.no_timestamps_token_id - 2, ...tokenizer.encode(` ${prompt}`, { add_special_tokens: false }), ...init] : init);
  let segments = toSegments(raw, begin, tokenizer, language);
  // 识别陷入重复，或把提示语当成内容念了出来：去掉提示再试一次
  const text = normalizeText(segments.map((s) => s.text).join(''));
  if (prompt && (!text || looping(text) || normalizeText(prompt).includes(text))) { raw = await run(init); segments = toSegments(raw, begin, tokenizer, language); }
  return segments.map(dropLoops);
}

const LANGUAGE_NAMES: Record<string, string> = { zh: 'chinese', yue: 'chinese', ja: 'japanese', th: 'thai', lo: 'lao', my: 'myanmar' };
function toSegments({ tokens, times }: { tokens: number[]; times: number[] }, begin: number, tokenizer: Whisper['tokenizer'], language: string): Segment[] {
  const out: Segment[] = [];
  let ids: number[] = [], at: number[] = [];
  const flush = (endMs: number | null) => {
    if (!ids.length) return;
    const [words, , indices] = tokenizer.combineTokensIntoWords(ids, LANGUAGE_NAMES[language] ?? 'english');
    const timed: TimedWord[] = [];
    words.forEach((text, i) => {
      const t = fullWidthPunctuation(text.replace(/\uFFFD/g, ''));
      const startMs = Math.round(at[indices[i]![0]!]! * 1000), last = at[indices[i]!.at(-1)! + 1];
      const stop = Math.round((last ?? (endMs !== null ? endMs / 1000 : startMs / 1000 + 0.4)) * 1000);
      const previous = timed.at(-1);
      if (previous && continuesWord(previous.text, t)) { previous.text += t.trim(); previous.endMs = Math.max(previous.endMs, stop); } else if (t.trim()) timed.push({ text: t.trim(), startMs, endMs: Math.max(startMs + 20, stop) });
    });
    if (timed.length) out.push({ startMs: timed[0]!.startMs, endMs: timed.at(-1)!.endMs, text: joinWords(timed), words: timed });
    ids = []; at = [];
  };
  tokens.forEach((token, i) => {
    if (token >= begin) flush((token - begin) * 20);
    else if (token < begin - 107) { ids.push(token); at.push(times[i] ?? at.at(-1) ?? 0); }
  });
  flush(null);
  return out;
}

const looping = (text: string) => /(.{1,12}?)\1{5,}/.test(text);
/** 同一小段连续出现很多次是识别卡住的表现，只保留一次 */
function dropLoops(s: Segment): Segment {
  if (!looping(normalizeText(s.text))) return s;
  const words: TimedWord[] = [];
  for (const w of s.words) {
    let repeated = false;
    for (let n = 1; n <= 6 && !repeated; n++) { const recent = words.slice(-n * 2 + 1).map((x) => x.text); if (recent.length === n * 2 - 1) { const all = [...recent, w.text]; repeated = all.slice(0, n).join('') === all.slice(n).join(''); } }
    if (!repeated) words.push(w); else words.at(-1)!.endMs = w.endMs;
  }
  return { ...s, words, text: joinWords(words) };
}

/** 窗口内时间 → 整段时间，并收紧到实际说话的范围：词的起点常被拖进前面的静音 */
function shift(s: Segment, window: Span, spans: readonly Span[]): Segment {
  const words = s.words.map((w) => {
    let startMs = w.startMs + window.startMs, endMs = Math.min(w.endMs + window.startMs, window.endMs);
    const inside = spans.find((x) => x.endMs > startMs && x.startMs < endMs);
    if (inside) { startMs = Math.max(startMs, inside.startMs); endMs = Math.min(endMs, Math.max(startMs + 20, spans.findLast((x) => x.startMs < endMs)!.endMs)); }
    // 单个字不会说一秒多，多出来的是后面的停顿
    const longest = isCjk(w.text) ? 350 * Math.max(1, normalizeText(w.text).length) + 250 : 1500;
    return { text: w.text, startMs: Math.round(startMs), endMs: Math.round(Math.min(Math.max(startMs + 20, endMs), startMs + longest)) };
  });
  return { startMs: words[0]?.startMs ?? 0, endMs: words.at(-1)?.endMs ?? 0, words, text: joinWords(words) };
}
