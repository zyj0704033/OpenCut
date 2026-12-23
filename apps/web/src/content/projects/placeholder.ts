import { catalog } from '@opencut/core';
import type { ProjectTemplate } from './templates.ts';

type G = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
const hash = (a: number, b: number) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** 两色混合，t 为后者占比 */
const mix = (a: string, b: string, t: number, alpha = 1) => { const x = rgb(a), y = rgb(b); return `rgba(${x.map((v, i) => Math.round(v + (y[i]! - v) * t)).join()},${alpha})`; };
interface Scene { g: G; w: number; h: number; /** 短边 */ u: number; a: string; b: string; i: number; r(k: number): number }

function orb({ g, w, h }: Scene, cx: number, cy: number, r: number, color: string, disc = true): void {
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, r * 5); glow.addColorStop(0, mix(color, color, 0, 0.75)); glow.addColorStop(0.2, mix(color, color, 0, 0.32)); glow.addColorStop(1, mix(color, color, 0, 0));
  g.fillStyle = glow; g.fillRect(0, 0, w, h);
  if (disc) { g.fillStyle = mix(color, '#ffffff', 0.45); g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill(); }
}
function bokeh(s: Scene, count: number, color: string): void {
  const { g, w, h, u } = s;
  for (let k = 0; k < count; k++) { const r = u * (0.02 + 0.075 * hash(s.i + k, 7)); g.beginPath(); g.arc(w * hash(s.i * 3 + k, 1), h * hash(s.i * 5 + k, 2), r, 0, Math.PI * 2); g.fillStyle = mix(k % 3 ? color : '#ffffff', '#ffffff', 0.25, 0.07 + 0.16 * hash(k, s.i)); g.fill(); }
}
/** 层叠山峦，近处更深；末层可换成水面倒影 */
function mountains(s: Scene): void {
  const { g, w, h, u, a, b, i } = s, sunX = w * (0.25 + s.r(1) * 0.5), horizon = h * (0.5 + s.r(2) * 0.08), water = i % 3 === 1;
  orb(s, sunX, horizon - u * (0.16 + s.r(3) * 0.12), u * 0.055, '#fff1cf');
  for (let k = 0; k < 5; k++) {
    if (water && k > 2) break;
    const base = horizon + h * (k * 0.095 - 0.02), tall = u * (0.2 - k * 0.018), color = mix(a, b, 0.25 + k * 0.18);
    g.beginPath(); g.moveTo(0, h);
    for (let n = 0; n <= 160; n++) { const x = n / 160, p = x * (2.4 + k * 0.9) * Math.max(1, w / h) + i * 3.7 + k * 11; let y = 0, amp = 1, f = 1; for (let o = 0; o < 5; o++) { const q = p * f, c = Math.floor(q), t = q - c; y += amp * (hash(c, k + o) + (hash(c + 1, k + o) - hash(c, k + o)) * t * t * (3 - 2 * t)); amp *= 0.46; f *= 2.1; } g.lineTo(x * w, base - tall * (y - 0.55)); }
    g.lineTo(w, h); g.closePath();
    const f = g.createLinearGradient(0, base - tall, 0, base + h * 0.18); f.addColorStop(0, color); f.addColorStop(1, mix(a, b, 0.12 + k * 0.17)); g.fillStyle = f; g.fill();
  }
  if (water) {
    const top = horizon + h * 0.2, sea = g.createLinearGradient(0, top, 0, h); sea.addColorStop(0, mix(a, b, 0.35)); sea.addColorStop(1, mix(b, '#000000', 0.25)); g.fillStyle = sea; g.fillRect(0, top, w, h - top);
    for (let k = 0; k < 46; k++) { const y = top + (h - top) * (k / 46) ** 1.5, wide = u * (0.02 + 0.2 * (k / 46)) * (0.5 + hash(k, i)); g.fillStyle = `rgba(255,240,210,${0.4 * (1 - k / 60)})`; g.fillRect(sunX - wide / 2 + (hash(i, k) - 0.5) * u * 0.05, y, wide, Math.max(1, u * 0.003)); }
  }
}
/** 夜色楼群与窗灯 */
function city(s: Scene): void {
  const { g, w, h, u, a, b, i } = s;
  orb(s, w * (0.3 + s.r(1) * 0.4), h * 0.62, u * 0.16, a, false);
  for (let k = 0; k < 3; k++) {
    let x = -u * 0.05 * hash(i, k); const base = h * (0.8 + k * 0.08);
    for (let n = 0; x < w; n++) {
      const bw = u * (0.075 + 0.075 * hash(n + i * 9, k)), bh = u * (0.62 - k * 0.15) * (0.35 + 0.65 * hash(n * 3 + i, k + 5)), top = base - bh;
      const f = g.createLinearGradient(0, top, 0, base); f.addColorStop(0, mix(b, '#05060f', 0.15 + k * 0.28)); f.addColorStop(1, mix(a, b, 0.55 + k * 0.2)); g.fillStyle = f; g.fillRect(x, top, bw - u * 0.004, h - top);
      const cell = u * 0.019; if (k > 0) for (let yy = top + cell; yy < Math.min(h, base + u * 0.1); yy += cell * 1.5) for (let xx = x + cell * 0.7; xx < x + bw - cell; xx += cell * 1.25) { const q = hash(Math.round(xx * 7 / u * 40), Math.round(yy * 9 / u * 40) + i); if (q > 0.62) { g.fillStyle = q > 0.93 ? mix(a, '#ffffff', 0.35, 0.95) : `rgba(255,214,140,${0.25 + 0.6 * hash(xx, yy)})`; g.fillRect(xx, yy, cell * 0.55, cell * 0.75); } }
      x += bw;
    }
  }
  bokeh(s, 16, a);
}
/** 俯拍餐桌 */
function table(s: Scene): void {
  const { g, w, h, u, a, b, i } = s;
  bokeh(s, 10, a);
  const plate = (x: number, y: number, r: number, k: number) => {
    g.save(); g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = u * 0.05; g.shadowOffsetY = u * 0.02; g.fillStyle = k % 2 ? mix(b, '#ffffff', 0.12) : '#fbf5ec'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.restore();
    g.strokeStyle = 'rgba(0,0,0,.1)'; g.lineWidth = r * 0.03; g.beginPath(); g.arc(x, y, r * 0.8, 0, 7); g.stroke();
    const soup = g.createRadialGradient(x - r * 0.2, y - r * 0.25, 0, x, y, r * 0.76); soup.addColorStop(0, mix(a, '#ffffff', 0.3)); soup.addColorStop(1, mix(a, b, 0.55)); g.fillStyle = soup; g.beginPath(); g.arc(x, y, r * 0.74, 0, 7); g.fill();
    const colors = ['#5fae4b', '#ffe08a', '#d9412f', '#fff4df', '#8a3b1c'];
    for (let n = 0; n < 26; n++) { const q = hash(n, i + k) * Math.PI * 2, d = r * 0.62 * Math.sqrt(hash(n + 40, i + k)), z = r * (0.05 + 0.1 * hash(n + 80, k)); g.fillStyle = colors[(n + k) % colors.length]!; g.beginPath(); g.ellipse(x + Math.cos(q) * d, y + Math.sin(q) * d, z, z * (0.45 + 0.5 * hash(n, k)), q, 0, 7); g.fill(); }
  };
  const cx = w * (0.4 + s.r(1) * 0.2), cy = h * (0.44 + s.r(2) * 0.1);
  plate(cx + u * 0.42, cy - u * 0.42, u * 0.17, 1); plate(cx - u * 0.44, cy + u * 0.4, u * 0.2, 3); plate(cx, cy, u * 0.31, 2);
  g.save(); g.translate(cx + u * 0.42, cy + u * 0.18); g.rotate(0.35); g.lineCap = 'round'; g.lineWidth = u * 0.018; for (const o of [0, 0.045]) { g.strokeStyle = '#3a1c10'; g.beginPath(); g.moveTo(u * o, -u * 0.3); g.lineTo(u * o * 0.6, u * 0.3); g.stroke(); } g.restore();
}
/** 花束与柔光 */
function flowers(s: Scene): void {
  const { g, w, h, u, a, b, i } = s;
  orb(s, w * 0.5, h * 0.42, u * 0.2, '#ffffff', false); bokeh(s, 22, a);
  for (let k = 0; k < 16; k++) {
    const side = k % 2 ? 1 : 0, x = w * (side ? 1 : 0) + (side ? -1 : 1) * u * (0.02 + 0.34 * hash(k, i)), y = h * (k % 4 < 2 ? 1 : 0) + (k % 4 < 2 ? -1 : 1) * u * (0.02 + 0.3 * hash(i, k + 3)), r = u * (0.055 + 0.06 * hash(k + 9, i)), tone = [mix(a, '#ffffff', 0.55), mix(a, '#ffffff', 0.2), mix(a, b, 0.4)][k % 3]!;
    g.fillStyle = mix(b, '#3f6b4a', 0.75); for (let l = 0; l < 2; l++) { const q = hash(k, l) * 7; g.beginPath(); g.ellipse(x + Math.cos(q) * r * 1.1, y + Math.sin(q) * r * 1.1, r * 0.75, r * 0.27, q, 0, 7); g.fill(); }
    for (let ring = 0; ring < 3; ring++) for (let p = 0; p < 7; p++) { const q = (p / 7) * Math.PI * 2 + ring * 0.45, d = r * (0.62 - ring * 0.21); g.fillStyle = tone; g.globalAlpha = 0.92; g.beginPath(); g.ellipse(x + Math.cos(q) * d, y + Math.sin(q) * d, r * (0.44 - ring * 0.09), r * (0.34 - ring * 0.07), q, 0, 7); g.fill(); g.globalAlpha = 0.16; g.strokeStyle = b; g.lineWidth = r * 0.04; g.stroke(); }
    g.globalAlpha = 1;
  }
}
/** 展台与几何产品 */
function stage(s: Scene): void {
  const { g, w, h, u, a, b, i } = s, cx = w * (i % 3 === 1 ? 0.64 : 0.5), floor = h * 0.7;
  orb(s, cx, h * 0.42, u * 0.2, a, false);
  const ground = g.createLinearGradient(0, floor, 0, h); ground.addColorStop(0, mix(b, a, 0.35)); ground.addColorStop(1, mix(b, '#000000', 0.4)); g.fillStyle = ground; g.fillRect(0, floor, w, h - floor);
  for (const [r, y, t] of [[0.36, 0.1, 0.5], [0.27, 0.045, 0.75]] as const) { const cy = floor + u * y, d = u * 0.045; g.fillStyle = mix(b, a, t * 0.6); g.beginPath(); g.ellipse(cx, cy + d, u * r, u * r * 0.24, 0, 0, Math.PI); g.lineTo(cx - u * r, cy); g.ellipse(cx, cy, u * r, u * r * 0.24, 0, Math.PI, 0, true); g.fill(); g.fillStyle = mix(a, '#ffffff', t * 0.35); g.beginPath(); g.ellipse(cx, cy, u * r, u * r * 0.24, 0, 0, 7); g.fill(); }
  g.save(); g.translate(cx, floor - u * 0.16); g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = u * 0.05; g.shadowOffsetY = u * 0.02;
  const body = g.createLinearGradient(-u * 0.2, -u * 0.2, u * 0.2, u * 0.2); body.addColorStop(0, '#ffffff'); body.addColorStop(0.5, mix(a, '#ffffff', 0.55)); body.addColorStop(1, mix(a, b, 0.5)); g.fillStyle = body; g.beginPath();
  if (i % 3 === 0) { g.arc(0, 0, u * 0.185, 0, 7); g.fill(); g.shadowColor = 'transparent'; g.lineWidth = u * 0.012; g.strokeStyle = 'rgba(255,255,255,.75)'; g.beginPath(); g.arc(0, 0, u * 0.13, 3.6, 5); g.stroke(); }
  else if (i % 3 === 1) { g.rotate(-0.1); g.roundRect(-u * 0.13, -u * 0.25, u * 0.26, u * 0.46, u * 0.04); g.fill(); g.shadowColor = 'transparent'; g.fillStyle = mix(b, '#000000', 0.35); g.beginPath(); g.roundRect(-u * 0.115, -u * 0.235, u * 0.23, u * 0.43, u * 0.03); g.fill(); orb({ ...s, w: 0, h: 0 }, 0, 0, u * 0.03, a, false); const sc = g.createLinearGradient(0, -u * 0.2, 0, u * 0.2); sc.addColorStop(0, mix(a, '#ffffff', 0.35)); sc.addColorStop(1, mix(a, b, 0.7)); g.fillStyle = sc; g.beginPath(); g.roundRect(-u * 0.098, -u * 0.215, u * 0.196, u * 0.39, u * 0.018); g.fill(); }
  else { g.arc(0, 0, u * 0.19, 0, Math.PI * 2); g.moveTo(u * 0.11, 0); g.arc(0, 0, u * 0.11, 0, Math.PI * 2); g.fill('evenodd'); }
  g.restore();
}
/** 斑斓气球与光斑 */
function party(s: Scene): void {
  const { g, w, h, u, a, b, i } = s, colors = [a, b, '#ffd34d', '#ffffff', '#ff8f6b'];
  bokeh(s, 26, a);
  for (let k = 0; k < 9; k++) {
    const x = w * (0.06 + 0.88 * hash(k * 3, i)), y = h * (0.12 + 0.62 * hash(i * 2, k)), r = u * (0.06 + 0.055 * hash(k, i + 4)), f = g.createRadialGradient(x - r * 0.35, y - r * 0.45, r * 0.05, x, y, r * 1.25), c = colors[k % colors.length]!;
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = u * 0.003; g.beginPath(); g.moveTo(x, y + r * 1.2); g.bezierCurveTo(x + r * 0.6, y + r * 2.4, x - r * 0.6, y + r * 3.4, x + r * 0.2, y + r * 4.8); g.stroke();
    f.addColorStop(0, '#ffffff'); f.addColorStop(0.25, mix(c, '#ffffff', 0.35)); f.addColorStop(1, mix(c, '#5a2a50', 0.18)); g.fillStyle = f; g.beginPath(); g.ellipse(x, y, r, r * 1.2, 0, 0, 7); g.fill();
  }
}
const SCENES = { mountains, city, table, flowers, stage, party };
export type PlaceholderScene = keyof typeof SCENES;

/** 槽位占位图：按模板主题绘制的示意画面，写明该放什么 */
export function drawPlaceholder(g: G, w: number, h: number, t: ProjectTemplate, index: number, label = true): void {
  const [a, b] = t.palette, u = Math.min(w, h), sky = g.createLinearGradient(index % 2 ? u * 0.15 : 0, 0, index % 2 ? 0 : u * 0.15, h);
  sky.addColorStop(0, mix(a, b, t.scene === 'city' ? 0.85 : 0.08)); sky.addColorStop(0.55, mix(a, t.scene === 'city' ? b : '#ffffff', t.scene === 'city' ? 0.45 : 0.18)); sky.addColorStop(1, mix(a, b, 0.75)); g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.save(); SCENES[t.scene]({ g, w, h, u, a, b, i: index, r: (k) => hash(index + 1, k) }); g.restore();
  if (!label) return;
  const family = catalog.getOf('font', 'font_sans')!.family, shade = g.createLinearGradient(0, h * 0.72, 0, h); shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.5)'); g.fillStyle = shade; g.fillRect(0, h * 0.72, w, h * 0.28);
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.globalAlpha = 0.92; g.font = `700 ${u * 0.036}px ${family}`; g.fillText(t.slots[index]!.label, w / 2, h - u * 0.085);
  g.globalAlpha = 0.65; g.font = `400 ${u * 0.022}px ${family}`; g.fillText('替换为你的素材', w / 2, h - u * 0.042); g.globalAlpha = 1;
}
