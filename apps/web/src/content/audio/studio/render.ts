/** 生成全部音乐与音效文件。用法：node render.ts <临时目录> [music|sfx] [序号/总数] [只渲染这些 id，逗号分隔]；产物写入 public/content/audio */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { SR, peakOf, type Bus } from './dsp.ts';
import { renderSong } from './song.ts';
import { songs } from './songs.ts';
import { effects, renderEffect } from './sfx.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
const [tmp = '/tmp', kind = 'all', shard = '0/1', only] = process.argv.slice(2);
const target = join(import.meta.dirname, '../../../../public/content/audio'), [index, count] = shard.split('/').map(Number) as [number, number];
mkdirSync(target, { recursive: true }); mkdirSync(tmp, { recursive: true });

export function wav(bus: Bus): Buffer {
  const n = bus.l.length, b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, bus.l[i]!)) * 32767), 44 + i * 4); b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, bus.r[i]!)) * 32767), 46 + i * 4); }
  return b;
}
function save(id: string, bus: Bus, bitrate: string): void {
  const file = join(tmp, `${id}.wav`); writeFileSync(file, wav(bus));
  // bitexact 去掉时间戳等随机信息，保证重新生成结果一致
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', file, '-c:a', 'libopus', '-b:a', bitrate, '-vbr', 'on', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-map_metadata', '-1', join(target, `${id}.opus`)]);
  if (!process.env.KEEP_WAV) rmSync(file);
}
const jobs = [
  ...(kind !== 'sfx' ? songs.map((s) => ({ id: `music_${s.id}`, run: () => { const r = renderSong(s); return { ...r, rate: '96k' }; } })) : []),
  ...(kind !== 'music' ? Object.keys(effects).map((id) => ({ id: `sfx_${id}`, run: () => ({ ...renderEffect(id), rate: '64k' }) })) : []),
].filter((j) => !only || only.split(',').some((x) => j.id.includes(x))).filter((_, i) => i % count === index);
for (const job of jobs) {
  const t = Date.now(), r = job.run(); save(job.id, r.bus, r.rate);
  console.log(JSON.stringify({ id: job.id, durationMs: r.durationMs, lufs: Math.round(r.lufs * 10) / 10, peak: Math.round(peakOf(r.bus) * 1000) / 1000, took: Date.now() - t }));
}
