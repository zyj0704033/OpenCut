// 渲染示例工程的画面素材。用法：
//   node scripts/demo/render.mjs still <输出目录> [宽] [场景:秒 …]   出静帧检查画面
//   node scripts/demo/render.mjs video <输出目录> [宽] [场景 …]        出 30 帧 H.264
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { chromium } from 'playwright';
import { launchOptions } from '../../tests/support/chrome.ts';
import { SCENES, fragment } from './scenes.mjs';

const [mode, out, ...rest] = process.argv.slice(2), FPS = 30;
mkdirSync(out, { recursive: true });
// 帧数据经本地请求回传，比在进程间编码快得多
let receive;
const server = createServer((req, res) => {
  if (req.method !== 'POST') { res.setHeader('Content-Type', 'text/html'); res.end('<canvas></canvas>'); return; }
  const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { receive(Buffer.concat(parts)); res.end(); });
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch(launchOptions), page = await browser.newPage();
page.on('console', (m) => console.error(m.text())); page.on('pageerror', (e) => console.error(e));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.evaluate(() => {
  const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false });
  let u, height;
  window.setup = (vertex, fragment, w, h) => {
    const make = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram(); gl.attachShader(p, make(gl.VERTEX_SHADER, vertex)); gl.attachShader(p, make(gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p); canvas.width = w; canvas.height = height = h; gl.viewport(0, 0, w, h);
    u = Object.fromEntries(['R', 'T', 'AA'].map((n) => [n, gl.getUniformLocation(p, n)])); gl.uniform2f(u.R, w, h);
  };
  window.frame = async (t, aa) => {
    gl.uniform1f(u.T, t); gl.uniform1i(u.AA, aa); gl.enable(gl.SCISSOR_TEST);
    // 分条绘制，单次提交不会过长
    for (let y = 0; y < height; y += 90) { gl.scissor(0, y, canvas.width, 90); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish(); }
    const pixels = new Uint8Array(canvas.width * height * 4); gl.readPixels(0, 0, canvas.width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    await fetch('/', { method: 'POST', body: pixels });
  };
});
const VERTEX = '#version 300 es\nvoid main(){ gl_Position=vec4(vec2[](vec2(-1,-1),vec2(3,-1),vec2(-1,3))[gl_VertexID],0,1); }';
const setup = (name, w, h) => page.evaluate(([v, f, a, b]) => window.setup(v, f, a, b), [VERTEX, fragment(name), w, h]);
const frame = async (t, aa) => { const got = new Promise((r) => { receive = r; }); await page.evaluate(([a, b]) => window.frame(a, b), [t, aa]); return got; };
const encode = (args, w, h) => { const p = spawn(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(FPS), '-i', '-', ...args], { stdio: ['pipe', 'inherit', 'inherit'] }); return p; };

if (mode === 'still') {
  const w = Number(rest[0] ?? 640), h = Math.round(w * 9 / 32) * 2;
  for (const spec of rest.slice(1).length ? rest.slice(1) : Object.keys(SCENES).map((n) => `${n}:2`)) {
    const [name, t] = spec.split(':'), began = Date.now();
    await setup(name, w, h); const data = await frame(Number(t), SCENES[name].samples);
    const p = encode(['-vf', 'vflip', '-frames:v', '1', join(out, `${name}-${t}.png`)], w, h); p.stdin.end(data); await once(p, 'close');
    console.log(name, t, `${Date.now() - began} ms`);
  }
} else {
  const w = Number(rest[0] ?? 1280), h = Math.round(w * 9 / 32) * 2;
  for (const name of rest.length > 1 ? rest.slice(1) : Object.keys(SCENES)) {
    const began = Date.now(), { seconds, samples } = SCENES[name];
    await setup(name, w, h);
    const p = encode(['-vf', 'vflip,scale=out_color_matrix=bt709:out_range=tv', '-c:v', 'libx264', '-preset', 'slow', '-crf', String(SCENES[name].crf ?? 21), '-pix_fmt', 'yuv420p', '-g', '30', '-profile:v', 'high', '-level', '4.0', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', join(out, `${name}.mp4`)], w, h);
    for (let i = 0; i < seconds * FPS; i++) if (!p.stdin.write(await frame(i / FPS, samples))) await once(p.stdin, 'drain');
    p.stdin.end(); await once(p, 'close');
    console.log(name, `${Math.round((Date.now() - began) / 1000)} s`);
  }
}
await browser.close(); server.close();
