// 第一步：本机合成配音，再用语音识别得出每个字的时间。只用许可宽松的模型，首次运行会下载约 380MB。
//   node scripts/arena/voice.mjs <工作目录> [模型缓存目录]
// 产出 <工作目录>/<编号>.wav 与 <编号>.json（文稿时间）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as ort from 'onnxruntime-web';
import { Lexicon, normalizeChinese, phonemize } from '../../apps/web/src/ai/lib/tts-text.ts';
import { TALKS } from './talks.mjs';

// 本仓库不安装原生推理引擎，改用应用自带的 WebAssembly 版
globalThis[Symbol.for('onnxruntime')] = ort;
const { env, AutoProcessor, AutoTokenizer, StyleTextToSpeech2Model, Tensor, WhisperForConditionalGeneration } = await import('@huggingface/transformers');

const [out, cache = join(out, 'models')] = process.argv.slice(2), RATE = 24000, LEAD_MS = 700;
env.cacheDir = cache; env.useWasmCache = false; ort.env.wasm.wasmPaths = undefined; ort.env.wasm.numThreads = 4; mkdirSync(out, { recursive: true });
async function file(repo, path) {
  const at = join(cache, repo, path);
  if (!existsSync(at)) {
    const r = await fetch(`https://huggingface.co/${repo}/resolve/main/${path}`);
    if (!r.ok) throw new Error(`下载失败 ${repo}/${path}`);
    mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, Buffer.from(await r.arrayBuffer()));
  }
  return readFileSync(at);
}
const REPO = 'onnx-community/Kokoro-82M-v1.1-zh-ONNX';
const zh = new Lexicon((await file('csukuangfj/kokoro-multi-lang-v1_1', 'lexicon-zh.txt')).toString()), { vocab } = JSON.parse(await file(REPO, 'tokenizer.json')).model;
const tts = await StyleTextToSpeech2Model.from_pretrained(REPO, { dtype: 'q8', device: 'auto' });
const ASR = 'onnx-community/whisper-small_timestamped', [whisper, processor, tokenizer] = await Promise.all([WhisperForConditionalGeneration.from_pretrained(ASR, { dtype: 'q8', device: 'auto' }), AutoProcessor.from_pretrained(ASR), AutoTokenizer.from_pretrained(ASR)]);
/** 逐词的文字与开始秒数，做法与应用里的语音识别相同 */
async function recognize(samples) {
  const c = whisper.generation_config, { input_features } = await processor(samples), timestamp = c.no_timestamps_token_id + 1;
  const ids = [c.no_timestamps_token_id - 2, ...tokenizer.encode(' 以下是普通话的句子，使用简体中文和标点。', { add_special_tokens: false }), c.decoder_start_token_id, c.lang_to_id['<|zh|>'], c.task_to_id.transcribe];
  const r = await whisper.generate({ inputs: input_features, decoder_input_ids: ids, language: 'zh', task: 'transcribe', return_timestamps: true, return_token_timestamps: true, num_frames: Math.floor(samples.length / 160) });
  const times = r.token_timestamps.tolist()[0], tokens = r.sequences.tolist()[0].map((id, i) => ({ id: Number(id), at: times[i] })).slice(ids.length).filter((t) => t.id < timestamp - 107);
  const [words, , indices] = tokenizer.combineTokensIntoWords(tokens.map((t) => t.id), 'chinese');
  return words.map((text, i) => ({ text, a: tokens[indices[i][0]].at, b: tokens[indices[i].at(-1) + 1]?.at ?? tokens[indices[i].at(-1)].at + 0.2 }));
}

async function speak(text, voice) {
  const ids = [0, ...[...phonemize(text, zh, null)].map((c) => vocab[c]).filter((v) => v !== undefined), 0], styles = new Float32Array(new Uint8Array(await file(REPO, `voices/${voice}.bin`)).buffer), row = ids.length - 3;
  const { waveform } = await tts({ input_ids: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]), style: new Tensor('float32', styles.slice(row * 256, (row + 1) * 256), [1, 256]), speed: new Tensor('float32', [1], [1]) });
  let x = waveform.data, a = 0, b = x.length;
  while (Math.abs(x[a]) < 0.008) a++;
  while (Math.abs(x[b - 1]) < 0.008) b--;
  x = Float32Array.from(x.subarray(a, b));
  const fade = RATE * 0.005, peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return x.map((v, i) => (v / peak) * 0.8 * Math.min(1, i / fade, (x.length - 1 - i) / fade));
}
/** 识别整段录音（每次不超过 28 秒，从停顿处断开），返回逐字时间 */
async function hear(all, lines) {
  const ratio = RATE / 16000, out = [];
  for (let i = 0; i < lines.length;) {
    let j = i; while (lines[j + 1] && lines[j + 1].endMs - lines[i].startMs < 27_500) j++;
    const from = lines[i].startMs - 300, x = all.subarray(Math.round((from / 1000) * RATE), Math.round(((lines[j].endMs + 300) / 1000) * RATE));
    const low = Float32Array.from({ length: Math.floor((x.length - 1) / ratio) }, (_, k) => { const p = k * ratio, n = Math.floor(p); return x[n] + (x[n + 1] - x[n]) * (p - n); });
    for (const { text, a, b } of await recognize(low)) { const s = [...normalizeChinese(text).replace(/[^\p{L}\p{N}]/gu, '')]; s.forEach((c, k) => out.push({ c, ms: from + (a + ((b - a) * k) / s.length) * 1000 })); }
    i = j + 1;
  }
  return out;
}
/** 识别结果与原文逐字对齐，得到每个原文字的开始时间；没对上的在相邻字之间均分。每句首尾以波形为准 */
function align(heard, lines) {
  const want = lines.flatMap((l, line) => [...l.text].map((c, k) => ({ c, line, k }))), n = want.length, m = heard.length;
  const same = (i, j) => want[i].c === heard[j].c && heard[j].ms > lines[want[i].line].startMs - 200 && heard[j].ms < lines[want[i].line].endMs + 100;
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0)), known = lines.map((l) => new Map([[0, l.startMs], [l.text.length, l.endMs]]));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = same(i, j) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const matched = lines.map(() => 0);
  for (let i = 0, j = 0; i < n && j < m;) if (same(i, j)) { const w = want[i]; matched[w.line]++; if (w.k) known[w.line].set(w.k, heard[j].ms); i++; j++; } else if (best[i + 1][j] >= best[i][j + 1]) i++; else j++;
  return lines.map((l, i) => {
    const chars = [...l.text], keys = [...known[i].keys()].sort((a, b) => a - b), starts = [l.startMs];
    // 相邻两字至少隔 60 毫秒
    for (let k = 1; k < chars.length; k++) { const a = keys.findLast((x) => x <= k), b = keys.find((x) => x >= k), at = (x) => known[i].get(x), t = a === b ? at(a) : at(a) + ((at(b) - at(a)) * (k - a)) / (b - a); starts.push(Math.round(Math.min(l.endMs - (chars.length - k) * 60, Math.max(starts[k - 1] + 60, t)))); }
    console.log(`${l.startMs}-${l.endMs}`, `认出 ${matched[i]}/${chars.length}`, l.text);
    return { ...l, words: chars.map((text, k) => ({ text, startMs: starts[k], endMs: starts[k + 1] ?? l.endMs })) };
  });
}
function wav(x) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(v * 32767), 44 + i * 2));
  return b;
}
for (const talk of TALKS) {
  const parts = [], lines = []; let ms = LEAD_MS;
  for (const { text, say, gapMs, keep } of talk.lines) {
    const x = await speak(say, talk.voice), startMs = Math.round(ms), endMs = Math.round(ms + (x.length / RATE) * 1000);
    parts.push([startMs, x]); lines.push({ text, keep, startMs, endMs }); ms = endMs + gapMs;
    console.log(talk.id, `${startMs}-${endMs}`, text);
  }
  const durationMs = Math.ceil(ms / 100) * 100, all = new Float32Array((durationMs / 1000) * RATE);
  for (const [at, x] of parts) all.set(x, Math.round((at / 1000) * RATE));
  writeFileSync(join(out, `${talk.id}.wav`), wav(all));
  const heard = await hear(all, lines);
  console.log(`${talk.id} 听成：${heard.map((h) => h.c).join('')}`);
  writeFileSync(join(out, `${talk.id}.json`), JSON.stringify({ durationMs, lines: align(heard, lines) }));
}
process.exit();
