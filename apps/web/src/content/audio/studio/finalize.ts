/** 渲染完成后运行：核对目录登记的时长，并生成面板用的波形缩略 peaks.json。用法：node finalize.ts */
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { musicResources, sfxResources } from '../../../../../../packages/core/src/catalog/builtin/content/audio.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string, dir = join(import.meta.dirname, '../../../../public/content/audio'), files = new Set(readdirSync(dir));
const out: Record<string, string> = {}, problems: string[] = [];
for (const r of [...musicResources, ...sfxResources]) {
  if (!files.delete(`${r.id}.opus`)) { problems.push(`缺少文件 ${r.id}`); continue; }
  const raw = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', join(dir, `${r.id}.opus`), '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 }), x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  const ms = (x.length / 8000) * 1000; if (Math.abs(ms - r.durationMs) > 30) problems.push(`${r.id} 时长 ${Math.round(ms)}，登记为 ${r.durationMs}`);
  const n = 64, level = Array.from({ length: n }, (_, i) => { let s = 0; const a = Math.floor((i * x.length) / n), b = Math.floor(((i + 1) * x.length) / n); for (let k = a; k < b; k++) s += x[k]! ** 2; return Math.sqrt(s / Math.max(1, b - a)); }), top = Math.max(...level, 1e-6);
  out[r.id] = level.map((v) => Math.round(Math.sqrt(v / top) * 35).toString(36)).join('');
}
for (const f of files) problems.push(`未登记的文件 ${f}`);
writeFileSync(join(import.meta.dirname, '../peaks.json'), JSON.stringify(out, null, 1));
console.log(problems.length ? problems.join('\n') : `全部 ${Object.keys(out).length} 个音频无误`); process.exitCode = problems.length ? 1 : 0;
