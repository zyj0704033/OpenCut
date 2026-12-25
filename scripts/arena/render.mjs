// 第二步：画出口播画面并与配音合成。画面上直接写着第几句、正在说的话和停顿，一眼能看出哪句被删、切点在哪。
//   node scripts/arena/render.mjs <voice.mjs 的工作目录> [--still 秒,秒]
// 产出 apps/web/public/content/arena/*.mp4 与 apps/web/src/arena/cases/talks.json；--still 只在工作目录出静帧
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { chromium } from 'playwright';
import { launchOptions } from '../../tests/support/chrome.ts';
import { TALKS } from './talks.mjs';

const [work, flag, times] = process.argv.slice(2), still = flag === '--still' ? times.split(',').map(Number) : null, FPS = 30, W = 1280, H = 720;
const web = join(import.meta.dirname, '../../apps/web'), fonts = join(web, 'public/content/fonts/noto-sans-sc'), out = join(web, 'public/content/arena');
mkdirSync(out, { recursive: true });
const talks = TALKS.map((t) => ({ ...t, ...JSON.parse(readFileSync(join(work, `${t.id}.json`), 'utf8')) }));
/** 每帧的音量 0..1，用来让嘴巴跟着动 */
const loudness = (id, frames) => { const b = readFileSync(join(work, `${id}.wav`)), x = new Int16Array(new Uint8Array(b.subarray(44)).buffer), n = 24000 / FPS; return Array.from({ length: frames }, (_, f) => Math.min(1, Math.sqrt(x.subarray(f * n, (f + 1) * n).reduce((s, v) => s + (v / 32768) ** 2, 0) / n) * 6)); };

let receive;
const server = createServer((req, res) => {
  if (req.method === 'POST') { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { receive(Buffer.concat(parts)); res.end(); }); return; }
  if (/^\/[\w.-]+\.(woff2|json)$/.test(req.url)) { res.end(readFileSync(join(fonts, req.url))); return; }
  res.setHeader('Content-Type', 'text/html'); res.end('<canvas></canvas>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch(launchOptions), page = await browser.newPage();
page.on('pageerror', (e) => console.error(e));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.evaluate(async ([w, h, sample]) => {
  for (const f of await (await fetch('/faces.json')).json()) document.fonts.add(new FontFace('Sans', `url(/${f.file})`, { weight: f.weight, unicodeRange: f.range }));
  for (const weight of [500, 900]) await document.fonts.load(`${weight} 40px Sans`, sample);
  const canvas = document.querySelector('canvas'); canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true }), INK = '#2b2622';
  const box = (x, y, bw, bh, r, fill) => { g.beginPath(); g.roundRect(x, y, bw, bh, r); g.fillStyle = fill; g.fill(); };
  const disc = (x, y, rx, ry, fill) => { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, 7); g.fillStyle = fill; g.fill(); };
  const write = (s, x, y, size, weight, fill, align = 'left') => { g.font = `${weight} ${size}px Sans`; g.textAlign = align; g.fillStyle = fill; g.fillText(s, x, y); };
  function person(x, y, t, mouth, accent, prop) {
    const bob = Math.sin(t * 1.7) * 4 - mouth * 5;
    box(x - 125, y + 118, 250, 220, 90, accent); box(x - 30, y + 80 + bob, 60, 70, 24, '#f0bd97');
    disc(x, y + bob, 92, 100, '#f8cfae'); g.beginPath(); g.ellipse(x, y - 22 + bob, 98, 88, 0, Math.PI, 0); g.fillStyle = INK; g.fill(); const hair = prop === 'cup' ? 150 : 46; box(x - 98, y - 32 + bob, 26, hair, 12, INK); box(x + 72, y - 32 + bob, 26, hair, 12, INK);
    const blink = t % 3.7 < 0.12 ? 1.5 : 9; disc(x - 34, y + 8 + bob, 8, blink, INK); disc(x + 34, y + 8 + bob, 8, blink, INK);
    disc(x - 56, y + 34 + bob, 14, 8, '#f3a98a'); disc(x + 56, y + 34 + bob, 14, 8, '#f3a98a'); disc(x, y + 50 + bob, 17 - mouth * 3, 3 + mouth * 17, '#a63d32');
    if (prop === 'headphone') { g.lineWidth = 16; g.strokeStyle = accent; g.beginPath(); g.arc(x, y - 8 + bob, 108, Math.PI * 1.03, Math.PI * 1.97); g.stroke(); box(x - 124, y - 22 + bob, 36, 68, 16, accent); box(x + 88, y - 22 + bob, 36, 68, 16, accent); }
    else { box(x + 70, y + 190, 78, 104, 12, '#ffffffcc'); box(x + 76, y + 238, 66, 50, 8, '#f3e3cd'); box(x + 76, y + 214, 66, 28, 6, '#8a5a35'); g.lineWidth = 7; g.strokeStyle = '#ff7a59'; g.beginPath(); g.moveTo(x + 112, y + 232); g.lineTo(x + 126, y + 158); g.stroke(); disc(x + 80, y + 262, 24, 22, '#f8cfae'); }
  }
  window.draw = (talk, t, mouth) => {
    const ms = t * 1000, [light, deep, accent] = talk.colors, now = talk.lines.findIndex((l) => ms >= l.startMs && ms < l.endMs), next = talk.lines.findIndex((l) => ms < l.startMs), line = talk.lines[now];
    const bg = g.createLinearGradient(0, 0, w, h); bg.addColorStop(0, light); bg.addColorStop(1, deep); g.fillStyle = bg; g.fillRect(0, 0, w, h);
    // 上方：标题与每句一格的进度
    write(talk.title, 56, 74, 30, 900, INK); write(`共 ${talk.lines.length} 句`, w - 56, 74, 26, 500, '#2b262299', 'right');
    const cell = (w - 112) / talk.lines.length;
    talk.lines.forEach((l, i) => { const p = Math.max(0, Math.min(1, (ms - l.startMs) / (l.endMs - l.startMs))); box(56 + i * cell, 96, cell - 6, 10, 5, '#ffffffb0'); if (p > 0) box(56 + i * cell, 96, Math.max(10, (cell - 6) * p), 10, 5, accent); });
    person(236, 316, t, mouth, accent, talk.prop);
    // 右侧气泡：第几句、说到哪个字；下方留空给字幕
    box(430, 190, 794, 300, 36, '#ffffff'); g.beginPath(); g.moveTo(434, 300); g.lineTo(396, 326); g.lineTo(434, 350); g.fillStyle = '#ffffff'; g.fill();
    if (line) {
      write(`第 ${now + 1} 句`, 480, 268, 44, 900, accent);
      [...line.text].forEach((c, i) => write(c, 480 + i * 54, 380, 50, 900, ms >= line.words[i].startMs ? INK : '#2b262238'));
    } else {
      const from = next < 0 ? talk.lines.at(-1).endMs : next ? talk.lines[next - 1].endMs : 0, to = next < 0 ? talk.durationMs : talk.lines[next].startMs;
      write('停顿', 480, 268, 44, 900, '#2b262266'); write(`${((ms - from) / 1000).toFixed(1)} 秒`, 480, 372, 64, 900, '#2b262240'); box(480, 416, 694, 12, 6, '#2b262214'); box(480, 416, Math.max(12, (694 * (ms - from)) / (to - from)), 12, 6, '#2b262240');
    }
  };
  window.frame = async (talk, t, mouth) => { window.draw(talk, t, mouth); await fetch('/', { method: 'POST', body: await new Promise((r) => { canvas.toBlob(r, 'image/jpeg', 0.96); }) }); };
}, [W, H, `${talks.flatMap((t) => [t.title, ...t.lines.map((l) => l.text)]).join('')}第共句停顿秒0123456789.`]);
const encode = (args) => spawn(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', ...args], { stdio: ['pipe', 'inherit', 'inherit'] });
const grab = async (id, i, mouth) => { const got = new Promise((r) => { receive = r; }); await page.evaluate(([k, t, m]) => window.frame(window[k], t, m), [id, i / FPS, mouth]); return got; };

for (const talk of talks) {
  const frames = Math.round((talk.durationMs / 1000) * FPS), mouths = loudness(talk.id, frames);
  await page.evaluate(([k, t]) => { window[k] = t; }, [talk.id, talk]);
  if (still) { for (const t of still) { const p = encode(['-frames:v', '1', join(work, `${talk.id}-${t}.png`)]); p.stdin.end(await grab(talk.id, Math.round(t * FPS), mouths[Math.round(t * FPS)] ?? 0)); await once(p, 'close'); } continue; }
  const p = encode(['-i', join(work, `${talk.id}.wav`), '-vf', 'scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-g', '30', '-profile:v', 'high', '-level', '4.0', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-c:a', 'aac', '-ar', '48000', '-b:a', '80k', '-movflags', '+faststart', join(out, `${talk.id}.mp4`)]);
  for (let i = 0; i < frames; i++) if (!p.stdin.write(await grab(talk.id, i, mouths[i]))) await once(p.stdin, 'drain');
  p.stdin.end(); await once(p, 'close');
  console.log(talk.id, `${talk.durationMs / 1000} 秒`);
}
await browser.close(); server.close();
if (!still) writeFileSync(join(web, 'src/arena/cases/talks.json'), `[\n${talks.map(({ id, name, title, durationMs, lines }) => ` { "id": "${id}", "name": "${name}", "title": "${title}", "durationMs": ${durationMs}, "lines": [\n${lines.map((l) => `  ${JSON.stringify(l)}`).join(',\n')}\n ] }`).join(',\n')}\n]\n`);
