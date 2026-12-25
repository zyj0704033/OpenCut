// 把镜头里黑子的位置写进「标注」的参数。镜头改动后运行：node scripts/graphic-demo/track.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { sunspotAt } from '../demo/scenes.mjs';

const dir = new URL('../../apps/web/src/content/graphic-demo/', import.meta.url), path = new URL('graphics/spot/graphic.json', dir), text = readFileSync(path, 'utf8'), { durationMs } = JSON.parse(text);
/** 太阳镜头从时间线这一刻开始，见 build.ts */
const SUN_MS = 4200, { atMs } = JSON.parse(readFileSync(new URL('media.json', dir), 'utf8')).graphics.find((g) => g.id === 'spot'), r = (v) => Math.round(v * 1e4) / 1e4, track = [];
for (let ms = 0; ms <= durationMs; ms += 100) { const p = sunspotAt((atMs - SUN_MS + ms) / 1000); track.push({ ms, x: r(p.x), y: r(p.y), w: r(p.w), h: r(p.h) }); }
writeFileSync(path, text.replace(/^( {4}"track": ).*$/m, `$1${JSON.stringify(track)}`));
console.log(`${track.length} 个点`);
