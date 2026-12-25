// 离线合成「动效示例」的配音，逐字时间取自合成模型自己给出的音素时长，精确到 25 毫秒。用法：
//   node scripts/graphic-demo/voice.mjs <模型目录> <运行目录> <输出目录> [音色]
// 模型目录与应用下载的内容相同：<仓库名>/resolve/main/<文件>，见 apps/web/src/ai/models/registry.ts
// 运行目录的 node_modules 里要有 onnxruntime-node（仓库本身不带）
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { Lexicon, phonemize } from '../../apps/web/src/ai/lib/tts-text.ts';

export const LINES = [
  { id: 'g1', text: '这几年，极光为什么变多了？', speed: 0.92 },
  { id: 'g2', text: '答案在太阳上。这一颗黑子，就装得下整个地球。', speed: 0.95 },
  { id: 'g3', text: '从二零二一到二零二三，黑子数，涨了三倍。', speed: 0.92 },
  { id: 'g4', text: '太阳越活跃，极光就越往南走。', speed: 0.92 },
];
const [models, runtime, out, voice = 'zf_001'] = process.argv.slice(2), RATE = 24000;
const ort = createRequire(join(resolve(runtime), 'x.js'))('onnxruntime-node');
const file = (repo, path) => join(resolve(models), repo, 'resolve/main', path);
const KOKORO = 'onnx-community/Kokoro-82M-v1.1-zh-ONNX';
const zh = new Lexicon(readFileSync(file('csukuangfj/kokoro-multi-lang-v1_1', 'lexicon-zh.txt'), 'utf8'));
const { vocab } = JSON.parse(readFileSync(file(KOKORO, 'tokenizer.json'))).model;
const styles = new Float32Array(new Uint8Array(readFileSync(file(KOKORO, `voices/${voice}.bin`))).buffer);
const model = await ort.InferenceSession.create(file(KOKORO, 'onnx/model_quantized.onnx'));

const wav = (x) => { const b = Buffer.alloc(44 + x.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40); x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2)); return b; };

mkdirSync(out, { recursive: true });
const result = [], KEEP = 0.08;
for (const { id, text, speed } of LINES) {
  const phones = [...phonemize(text, zh, null)].filter((c) => vocab[c] !== undefined), ids = [0, ...phones.map((c) => vocab[c]), 0], row = Math.min(styles.length / 256 - 1, phones.length - 1);
  const { waveform, duration } = await model.run({ input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]), style: new ort.Tensor('float32', styles.slice(row * 256, (row + 1) * 256), [1, 256]), speed: new ort.Tensor('float32', new Float32Array([speed]), [1]) });
  const x = waveform.data, d = [...duration.data].map(Number), unit = x.length / d.reduce((a, b) => a + b, 0);
  let a = 0, b = x.length; while (a < b && Math.abs(x[a]) < 0.004) a++; while (b > a && Math.abs(x[b - 1]) < 0.004) b--;
  a = Math.max(0, Math.round(a - RATE * KEEP)); b = Math.min(x.length, Math.round(b + RATE * KEEP));
  // 每个字的音素以声调数字结尾
  const ms = (samples) => Math.max(0, Math.round((samples - a) / RATE * 1000)), chars = [...text].filter((c) => /\p{Script=Han}/u.test(c)), words = [];
  let at = d[0] * unit, from = -1;
  phones.forEach((p, i) => { const end = at + d[i + 1] * unit; if (/[^\s/,.?!]/.test(p) && from < 0) from = at; if (/[1-5]/.test(p)) { words.push({ text: chars[words.length], startMs: ms(from), endMs: ms(end) }); from = -1; } at = end; });
  if (words.length !== chars.length) throw new Error(`${id} 字数对不上：${words.length} / ${chars.length}`);
  writeFileSync(join(out, `${id}.wav`), wav(x.slice(a, b)));
  result.push({ id, text, durationMs: Math.floor((b - a) / RATE * 1000), words });
  console.log(id, result.at(-1).durationMs, words.map((w) => `${w.text}${w.startMs}`).join(' '));
}
writeFileSync(join(out, 'voice.json'), JSON.stringify(result, null, 1));
