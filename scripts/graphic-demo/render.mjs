// 重新渲染「动效示例」的四段动效和首页封面，需要先装好 Remotion（graphic_status 会给出命令）。用法：
//   node scripts/graphic-demo/render.mjs [名字 …]
// 完整的生成顺序：
//   node scripts/demo/render.mjs video <目录> 1280 sun      太阳镜头，放到 public/content/graphic-demo/
//   node scripts/graphic-demo/voice.mjs …                   配音与逐字时间，填进 media.json（年份合成一个词）
//   node scripts/graphic-demo/track.mjs                     镜头里黑子的位置
//   node scripts/graphic-demo/render.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ffmpeg from 'ffmpeg-static';
import { createRenderer } from '../../packages/cli/src/graphic/renderer.ts';
import { graphicStatus, parseGraphic, workspaceDir } from '../../packages/cli/src/graphic/workspace.ts';

const web = new URL('../../apps/web/', import.meta.url), demo = new URL('src/content/graphic-demo/', web), out = fileURLToPath(new URL('public/content/graphic-demo/', web));
const status = graphicStatus();
if (!status.ready) { console.error(`还没有装 Remotion：${status.install}`); process.exit(1); }
const mediaPath = new URL('media.json', demo), text = readFileSync(mediaPath, 'utf8'), media = JSON.parse(text), wanted = process.argv.slice(2), renderer = createRenderer();
for (const { id } of media.graphics) {
  if (wanted.length && !wanted.includes(id)) continue;
  const dir = new URL(`graphics/${id}/`, demo), { title, ...settings } = JSON.parse(readFileSync(new URL('graphic.json', dir), 'utf8'));
  const files = Object.fromEntries(readdirSync(dir).filter((n) => n !== 'graphic.json').map((n) => [n, readFileSync(new URL(n, dir), 'utf8')]));
  const { output, stats } = await renderer.render(workspaceDir(), parseGraphic({ engine: 'remotion', files, ...settings }));
  copyFileSync(output, `${out}${id}.webm`); rmSync(output);
  console.log(title, `${Math.round(statSync(`${out}${id}.webm`).size / 1024)} KB`, JSON.stringify(stats));
}
renderer.close();
writeFileSync(mediaPath, text.replace(/"engineVersion": "[^"]*"/, `"engineVersion": "${status.version}"`));
// 封面：地球刚落进黑子。取靠上的一块，下方留给首页的文字
const at = 8900, spot = media.graphics.find((g) => g.id === 'spot').atMs;
execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-ss', String((at - 4200) / 1000), '-i', `${out}sun.mp4`, '-c:v', 'libvpx-vp9', '-ss', String((at - spot) / 1000), '-i', `${out}spot.webm`, '-filter_complex', '[0:v]scale=1280:720[a];[1:v]scale=1280:720[b];[a][b]overlay,crop=1120:630:120:30,scale=960:540', '-frames:v', '1', '-q:v', '4', '-update', '1', `${out}poster.jpg`]);
