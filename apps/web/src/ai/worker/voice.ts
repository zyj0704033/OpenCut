import { StyleTextToSpeech2Model, Tensor } from '@huggingface/transformers';
import { Lexicon, phonemize, splitSentences } from '../lib/tts-text.ts';
import { MODELS } from '../models/registry.ts';
import type { AiParams, AiResult } from './protocol.ts';
import type { Runtime } from './runtime.ts';

const RATE = 24000, STYLE = 256, MAX_TOKENS = 500;
/** 去掉首尾无声，保留少许余量；合成结果开头通常有几百毫秒空白 */
function trimSilence(x: Float32Array, keepMs = 40): Float32Array {
  const gate = 0.004, keep = (RATE * keepMs) / 1000;
  let a = 0, b = x.length;
  while (a < b && Math.abs(x[a]!) < gate) a++;
  while (b > a && Math.abs(x[b - 1]!) < gate) b--;
  return x.subarray(Math.max(0, a - keep), Math.min(x.length, b + keep));
}

export async function speak(rt: Runtime, { text, voice, speed }: AiParams<'speak'>): Promise<AiResult<'speak'>> {
  const latin = /[A-Za-z]|^[^\u3400-\u9fff]*$/.test(text);
  await rt.ensure(['voice', 'lexicon'], (f) => f === 'lexicon-us-en.txt' && !latin);
  rt.useTransformers();
  const read = async (path: string) => new Lexicon(new TextDecoder().decode(await rt.file(MODELS.lexicon.repo, path)));
  const zh = await rt.once('lexicon:zh', () => read('lexicon-zh.txt'));
  const en = latin ? await rt.once('lexicon:en', () => read('lexicon-us-en.txt')) : null;
  const { repo } = MODELS.voice;
  const vocab = await rt.once('voice:vocab', async () => (JSON.parse(new TextDecoder().decode(await rt.file(repo, 'tokenizer.json'))) as { model: { vocab: Record<string, number> } }).model.vocab);
  const styles = await rt.once(`voice:${voice}`, async () => new Float32Array(await rt.file(repo, `voices/${voice}.bin`)));
  const model = await rt.once('voice:model', () => StyleTextToSpeech2Model.from_pretrained(repo, { dtype: 'q8', device: 'wasm' }));

  const sentences = splitSentences(text), parts: Float32Array[] = [];
  const gap = new Float32Array(Math.round(RATE * 0.22 / speed));
  for (const [i, sentence] of sentences.entries()) {
    rt.progress(i / sentences.length);
    const tokens = [...phonemize(sentence, zh, en)].map((c) => vocab[c]).filter((v): v is number => v !== undefined).slice(0, MAX_TOKENS);
    if (!tokens.some((t) => t > 16)) continue; // 只有标点
    const ids = [0, ...tokens, 0], row = Math.min(styles.length / STYLE - 1, tokens.length - 1);
    const output = (await model({
      input_ids: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      style: new Tensor('float32', styles.slice(row * STYLE, (row + 1) * STYLE), [1, STYLE]),
      speed: new Tensor('float32', new Float32Array([speed]), [1]),
    })) as { waveform: Tensor };
    if (parts.length) parts.push(gap);
    parts.push(trimSilence(output.waveform.data as Float32Array));
  }
  if (!parts.length) throw new Error('没有可以朗读的文字，目前支持中文和英文');
  const samples = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { samples.set(p, at); at += p.length; }
  return { samples, sampleRate: RATE };
}
