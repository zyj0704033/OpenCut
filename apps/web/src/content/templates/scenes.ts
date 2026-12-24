import { ease } from '@opencut/core';
import { hash } from '../text/animations.ts';
import type { Canvas2D } from '../text/paint.ts';
import { around, fillRound, hGradient, line, shade, strokePart, type TemplateDef, type TextNode } from './kit.ts';

const stroke = (color: string, width: number) => ({ color, width, opacity: 1 });
const softShadow = { color: '#000000', opacity: 0.62, blur: 0.3, distance: 0.04, angle: 90 };
const left = (n: TextNode, x: number, y: number) => { n.x = x + n.w / 2; n.y = y; };
const span = (t: number, from: number, ms: number) => Math.max(0, Math.min(1, (t - from) / ms));
const back = (t: number) => ease('backOut', Math.max(0, Math.min(1, t)));
const GOLD = { angle: 90, stops: [{ offset: 0, color: '#fff7d6' }, { offset: 0.45, color: '#ffd878' }, { offset: 1, color: '#e09a2b' }] };

function star(g: Canvas2D, r: number, inner: number, n: number): void { g.beginPath(); for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * Math.PI * 2 - Math.PI / 2, k = i % 2 ? inner : r; g.lineTo(Math.cos(a) * k, Math.sin(a) * k); } g.closePath(); }
function heart(g: Canvas2D, s: number): void { g.beginPath(); g.moveTo(0, s * 0.9); g.bezierCurveTo(-s * 1.5, -s * 0.1, -s * 0.8, -s * 1.1, 0, -s * 0.35); g.bezierCurveTo(s * 0.8, -s * 1.1, s * 1.5, -s * 0.1, 0, s * 0.9); g.closePath(); }
function leaf(g: Canvas2D, x: number, y: number, angle: number, l: number, color: string): void { g.save(); g.translate(x, y); g.rotate(angle); g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(l * 0.5, -l * 0.34, l, 0); g.quadraticCurveTo(l * 0.5, l * 0.34, 0, 0); g.fillStyle = color; g.fill(); g.restore(); }

export const sceneTemplates: Record<string, TemplateDef> = {
  variety_burst: { intro: 700, build(k) {
    const a = k.text(0, { size: 14, font: 'font_huangyou', in: 'elastic_in', ms: 800, out: 'zoom_out', loop: 'jelly', loopMs: 1500, rotation: -5, style: { lineHeight: 1.05, gradient: { angle: 90, stops: [{ offset: 0.1, color: '#fffbd0' }, { offset: 0.5, color: '#ffe100' }, { offset: 0.95, color: '#ff8a00' }] }, strokes: [stroke('#5a1500', 0.05), stroke('#ff2f55', 0.045), stroke('#ffffff', 0.05)], shadow: { color: '#2a0a4a', opacity: 0.9, blur: 0, distance: 0.12, angle: 70 } } });
    const rx = a.w / 2 + 8, ry = a.h / 2 + 9;
    k.shape(-rx, -ry, rx * 2, ry * 2, { ms: 450 }, (g, { t, p }) => {
      g.scale(p, p); g.save(); g.beginPath(); g.ellipse(0, 0, rx, ry, 0, 0, 7); g.clip(); g.rotate(t / 2600); const n = 18, R = Math.hypot(rx, ry);
      for (let i = 0; i < n; i++) { g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, R, (i / n) * Math.PI * 2, ((i + 0.5) / n) * Math.PI * 2); g.closePath(); const l = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.95); l.addColorStop(0, '#ffffffee'); l.addColorStop(0.7, '#fff27aaa'); l.addColorStop(1, '#fff27a00'); g.fillStyle = l; g.fill(); }
      g.restore();
      for (let i = 0; i < 7; i++) { const q = hash(i, 4) * Math.PI * 2, s = 0.5 + 0.5 * Math.sin(t / 170 + i * 2); g.save(); g.translate(Math.cos(q) * rx * 0.88, Math.sin(q) * ry * 0.8); g.rotate(t / 700 + i); star(g, 1.5 * s + 0.6, 0.55 * s + 0.2, 4); g.fillStyle = i % 2 ? '#ffffff' : '#46e7ff'; g.fill(); g.restore(); }
    }, a);
  } },
  variety_question: { intro: 700, build(k) {
    const a = k.text(0, { size: 10, font: 'font_kuaile', in: 'pop_in', ms: 600, loop: 'swing', loopMs: 1300, style: { strokes: [stroke('#2b2f77', 0.08), stroke('#ffffff', 0.05)], color: '#ffffff', shadow: { ...softShadow, opacity: 0.4 } } });
    const colors = ['#ff5a7a', '#ffd23d', '#4fd8ff', '#8b7bff', '#5ee08a'], rx = a.w / 2 + 6, ry = a.h / 2 + 6;
    const mark = k.text('?', { size: 9, font: 'font_luckiest' }); mark.in.at = Infinity;
    k.shape(-rx - 4, -ry - 5, rx * 2 + 8, ry * 2 + 6, { ms: 800, easing: 'linear' }, (g, { t, p }) => {
      const f = mark.layout.glyphs[0]!.style; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      [[-0.95, -0.35], [-0.5, -0.95], [0.12, -1.02], [0.68, -0.85], [1, -0.2]].forEach(([x, y], i) => {
        const s = back((t - 200 - i * 110) / 280) * Math.min(1, p * 4); if (s <= 0) return;
        g.save(); g.translate(x! * rx, y! * ry + Math.sin(t / 260 + i * 1.7) * 0.7); g.rotate(Math.sin(t / 230 + i * 2) * 0.22 + x! * 0.3); const z = ((6 + (i % 3) * 1.6) / f.size) * s; g.scale(z, z); g.font = f.font;
        g.strokeStyle = '#ffffff'; g.lineWidth = f.size * 0.22; g.strokeText('?', 0, 0); g.fillStyle = colors[i]!; g.fillText('?', 0, 0); g.restore();
      });
    }, a);
  } },
  variety_stamp: { intro: 450, build(k) {
    const red = '#e0202f', a = k.text(0, { size: 12, font: 'font_sans_black', in: 'slam_in', ms: 420, color: red, rotation: -12, style: { letterSpacing: 0.06, lineHeight: 1.05, strokes: [stroke('#fff6ee', 0.035)] } });
    const w = a.w + 7, h = a.h + 4;
    k.shape(-w / 2 - 2, -h / 2 - 5, w + 4, h + 10, { ms: 240 }, (g, { t, p }) => {
      const q = span(t, 0, 230); g.globalAlpha = Math.min(1, q * 2) * Math.min(1, p * 2 + (t < 400 ? 1 : 0)); around(g, 0, 0, 2.6 - 1.6 * q ** 3, -12); g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, 2.4); g.strokeStyle = '#fff6ee'; g.lineWidth = 2.3; g.stroke(); g.strokeStyle = red; g.lineWidth = 1.4; g.stroke(); g.lineWidth = 0.4; g.beginPath(); g.roundRect(-w / 2 + 1.5, -h / 2 + 1.5, w - 3, h - 3, 1.4); g.stroke();
    }, a);
    // 印泥磨损：在成稿上抠掉细碎斑点
    k.shape(-w / 2, -h / 2, w, h, { at: 1, ms: 1 }, (g) => { g.globalCompositeOperation = 'destination-out'; g.rotate((-12 * Math.PI) / 180); for (let i = 0; i < 110; i++) { g.globalAlpha = 0.25 + hash(i, 5) * 0.5; g.beginPath(); g.ellipse((hash(i) - 0.5) * (w + 2), (hash(i, 1) - 0.5) * (h + 2), 0.1 + hash(i, 2) * 0.3, 0.08 + hash(i, 3) * 0.14, hash(i, 4) * 3, 0, 7); g.fill(); } });
  } },
  variety_marker: { intro: 900, build(k) {
    const a = k.text(0, { size: 9, font: 'font_sans_black', in: 'fade_in', ms: 300, color: '#1a1a1a', style: { strokes: [stroke('#ffffff', 0.07)] } });
    k.shape(-a.w / 2 - 2, a.h / 2 - 5.4, a.w + 4, 4.8, { at: 280, ms: 600, easing: 'easeInOut' }, (g, { p }) => {
      const x = -a.w / 2 - 2, w = (a.w + 4) * p, y = a.h / 2 - 3; if (w < 0.5) return; g.beginPath(); g.moveTo(x, y - 1.9); for (let i = 0; i <= 20; i++) g.lineTo(x + (w * i) / 20, y - 2 + (hash(i) - 0.5) * 0.45); g.lineTo(x + w + 0.7, y - 0.4); for (let i = 20; i >= 0; i--) g.lineTo(x + (w * i) / 20, y + 1.9 + (hash(i, 1) - 0.5) * 0.5); g.closePath(); g.fillStyle = '#ffe600'; g.fill();
    });
    // 荧光笔画在文字与描边之间：再叠一层无描边文字
    const top = k.text(k.slot(0), { size: 9, font: 'font_sans_black', in: 'fade_in', ms: 300, color: '#1a1a1a' }); top.y = a.y;
  } },
  variety_price: { intro: 700, build(k) {
    const up = k.text(0, { size: 4.4, font: 'font_sans_black', in: 'slide_up_in', at: 250, ms: 350, color: '#ffe14d' });
    const a = k.text(1, { size: 14, font: 'font_archivo', in: 'elastic_in', at: 300, ms: 800, loop: 'heartbeat', loopMs: 1000, style: { lineHeight: 1, letterSpacing: -0.02, strokes: [stroke('#a3001c', 0.03)] } });
    const dn = k.text(2, { size: 4, font: 'font_sans', in: 'slide_up_in', at: 500, ms: 350, style: { bold: true } });
    const h = up.h + a.h + dn.h; up.y = -h / 2 + up.h / 2 + 0.8; a.y = up.y + up.h / 2 + a.h / 2; dn.y = a.y + a.h / 2 + dn.h / 2;
    const r = Math.max(a.w / 2 + 6, h / 2 + 4.5);
    k.shape(-r - 1, -r - 1, r * 2 + 2, r * 2 + 2, { ms: 480 }, (g, { t, p }) => { const s = back(t / 420) * Math.min(1, p * 3); g.scale(s, s); g.rotate(-0.12 + t / 9000); star(g, r + 1, r - 1.2, 20); g.shadowColor = '#00000066'; shade(g, 18, 5); const l = g.createLinearGradient(0, -r, 0, r); l.addColorStop(0, '#ff4a4a'); l.addColorStop(1, '#e00034'); g.fillStyle = l; g.fill(); g.shadowColor = 'transparent'; g.beginPath(); g.arc(0, 0, r - 2.4, 0, 7); g.setLineDash([1.1, 0.9]); g.strokeStyle = '#ffd9a0'; g.lineWidth = 0.35; g.stroke(); }, up);
  } },

  list_points: { intro: 2300, build(k) {
    const max = Math.min(78, k.width - 12), t0 = k.text(0, { size: 6, font: 'font_sans_black', in: 'rise_in', at: 200, ms: 600, maxWidth: max - 8 });
    const rows = [1, 2, 3].filter((i) => k.slot(i)).map((i, n) => k.text(i, { size: 4.6, in: 'slide_left_in', at: 700 + n * 450, ms: 400, maxWidth: max - 16, style: { align: 'left', bold: true } }));
    const w = Math.max(t0.w, ...rows.map((r) => r.w + 7)) + 10, x = -w / 2 + 5; left(t0, x, 0);
    let y = t0.h / 2 + 3.2; for (const r of rows) { left(r, x + 7, y + r.h / 2); y += r.h + 2; }
    const top = -t0.h / 2 - 3.6, h = y + 1.8 - top;
    k.shape(-w / 2, top, w, h, { ms: 450 }, (g, { p }) => { g.globalAlpha = p; g.translate(0, (1 - p) * 4); fillRound(g, -w / 2, top, w, h, 2.4, '#0f1420d9'); fillRound(g, -w / 2, top + 3.4, 0.9, t0.h + 0.6, 0.4, '#2fd6c3'); }, t0);
    rows.forEach((r, n) => k.shape(x, r.y - 2, 4, 4, { at: 850 + n * 450, ms: 320 }, (g, { t, p }) => { const s = back((t - 850 - n * 450) / 300) * Math.min(1, p * 2); around(g, x + 2, r.y, s); g.beginPath(); g.arc(x + 2, r.y, 2.1, 0, 7); g.fillStyle = '#2fd6c3'; g.fill(); const c = new Path2D(); c.moveTo(x + 1, r.y + 0.1); c.lineTo(x + 1.75, r.y + 0.85); c.lineTo(x + 3.1, r.y - 0.75); g.lineCap = g.lineJoin = 'round'; strokePart(g, c, 3.2, span(t, 950 + n * 450, 250), '#08211e', 0.55); }));
  } },
  quote: { intro: 1700, build(k) {
    const a = k.text(0, { size: 7, font: 'font_serif', in: 'blur_in', at: 300, ms: 1100, maxWidth: Math.min(82, k.width - 14), style: { bold: true, lineHeight: 1.5, letterSpacing: 0.06, shadow: softShadow } });
    const b = k.text(1, { size: 4, font: 'font_wenkai', in: 'fade_in', at: 1100, ms: 500, color: '#fffaf0', style: { letterSpacing: 0.08, bold: true, shadow: softShadow } });
    b.y = a.h / 2 + b.h / 2 + 2;
    const q = k.text('“', { size: 20, font: 'font_abril', in: 'fade_in', ms: 500, color: '#ffcf6b', style: { lineHeight: 0.5 } }); q.y = -a.h / 2 - 2.6;
  } },
  step: { intro: 900, build(k) {
    const a = k.text(0, { size: 4, font: 'font_archivo', in: 'zoom_in', at: 180, ms: 350, color: '#1c1400' }), b = k.text(1, { size: 6.4, font: 'font_sans', in: 'rise_in', at: 380, ms: 500, maxWidth: Math.min(70, k.width - 14), style: { bold: true, align: 'left', shadow: softShadow } });
    const w = a.w + 5, h = a.h + 2; left(a, 2.5, 0); left(b, 0.4, h / 2 + b.h / 2 + 1.4);
    k.shape(0, -h / 2, w, h, { ms: 380 }, (g, { t, p }) => { const s = back(t / 340) * Math.min(1, p * 3); around(g, 0, 0, s); fillRound(g, 0, -h / 2, w, h, h / 2, hGradient(g, 0, w, '#ffd23d', '#ff9f2e')); }, a);
    const y = b.y + b.h / 2 + 1; k.shape(0.4, y, b.w, 0.8, { at: 500, ms: 600 }, (g, { p }) => fillRound(g, 0.4, y, b.w * p, 0.6, 0.3, '#ffb52e'));
  } },
  progress: { intro: 1500, build(k) {
    const w = Math.min(70, k.width - 16), value = Math.max(0, Math.min(100, parseFloat(k.slot(1).replace(/[^\d.]/g, '')) || 0)), suffix = /[^\d.\s]+$/.exec(k.slot(1))?.[0] ?? '', digits = (k.slot(1).split('.')[1] ?? '').replace(/\D/g, '').length;
    const a = k.text(0, { size: 5, in: 'slide_left_in', at: 100, ms: 400, style: { bold: true, shadow: softShadow } }), n = k.text(1, { size: 9, font: 'font_archivo' });
    n.in.at = Infinity; left(a, -w / 2, 0); n.x = w / 2 - n.w / 2; n.y = -1.4; const y = Math.max(a.h, n.h) / 2 + 1.2;
    k.shape(-w / 2, y, w, 3, { ms: 1400, easing: 'easeInOut' }, (g, { t, p }) => {
      const q = ease('easeInOut', span(t, 250, 1200)), out = Math.min(1, p * 4 + (t < 700 ? 1 : 0)); g.globalAlpha = Math.min(1, t / 200) * out;
      fillRound(g, -w / 2, y, w, 2.6, 1.3, '#ffffff3d'); const f = (w * value * q) / 100; fillRound(g, -w / 2, y, Math.max(2.6, f), 2.6, 1.3, hGradient(g, -w / 2, w / 2, '#2fd6c3', '#46a8ff', '#8f6bff'));
      const gl = n.layout.glyphs[0]?.style; if (!gl) return; const s = 9 / gl.size; g.translate(w / 2, n.y); g.scale(s, s); g.font = gl.font; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = gl.color; g.shadowColor = '#00000088'; shade(g, 12); g.fillText(`${(value * q).toFixed(digits)}${suffix}`, 0, 0);
    });
  } },
  like_bar: { intro: 1500, build(k) {
    const gap = 21, r = 6.6, on = ['#ff3b5c', '#ffb400', '#2f9bff'];
    [0, 1, 2].forEach((i) => {
      const x = (i - 1) * gap, at = 150 + i * 260, label = k.text(i, { size: 3.8, in: 'fade_in', at: at + 200, ms: 300, style: { bold: true, shadow: softShadow } }); label.x = x; label.y = r + 4.4;
      k.shape(x - r, -r, r * 2, r * 2, { at, ms: 420 }, (g, { t, p }) => {
        const e = t - at, lit = e > 620, s = back(e / 380) * Math.min(1, p * 2) * (1 + 0.25 * Math.exp(-(((e - 680) / 90) ** 2))) * (1 + 0.04 * Math.sin(t / 260 + i)); g.translate(x, 0); g.scale(Math.max(0, s), Math.max(0, s));
        if (lit) { const q = span(e, 620, 450); if (q < 1) for (let m = 0; m < 8; m++) { const d = (m / 8) * Math.PI * 2; g.beginPath(); g.arc(Math.cos(d) * r * (1 + q * 0.6), Math.sin(d) * r * (1 + q * 0.6), 0.6 * (1 - q), 0, 7); g.fillStyle = on[i]!; g.fill(); } }
        g.beginPath(); g.arc(0, 0, r, 0, 7); g.shadowColor = '#00000055'; shade(g, 12); g.fillStyle = lit ? on[i]! : '#ffffff'; g.fill(); g.shadowColor = 'transparent'; g.fillStyle = lit ? '#ffffff' : '#9aa1ad'; g.strokeStyle = g.fillStyle; g.lineJoin = g.lineCap = 'round';
        if (i === 0) { heart(g, 3); g.fill(); } else if (i === 1) { star(g, 3.8, 1.7, 5); g.lineWidth = 0.8; g.stroke(); g.fill(); } else { g.lineWidth = 1.3; line(g, -2.7, 0, 2.7, 0, g.fillStyle as string, 1.3); line(g, 0, -2.7, 0, 2.7, g.fillStyle as string, 1.3); }
      });
    });
  } },

  spring: { intro: 1500, build(k) {
    const a = k.text(0, { size: 16, font: 'font_mashan', in: 'blur_in', at: 250, ms: 1000, loop: 'shine', loopMs: 2600, style: { lineHeight: 1.1, gradient: GOLD, strokes: [stroke('#8a0f14', 0.045), stroke('#ffe7a8', 0.012)], shadow: { color: '#4a0004', opacity: 0.6, blur: 0.25, distance: 0.06, angle: 90 } } });
    const b = k.text(1, { size: 5.2, font: 'font_xiaowei', in: 'spread_in', at: 800, ms: 700, color: '#ffeec2', style: { letterSpacing: 0.12, shadow: softShadow } }); b.y = a.h / 2 + b.h / 2 + 1.6;
    const w = a.w / 2 + 13;
    k.shape(-w, -a.h / 2 - 2, w * 2, a.h + 4, { ms: 900 }, (g, { t, p }) => {
      const l = g.createRadialGradient(0, 0, 2, 0, 0, w); l.addColorStop(0, '#d3121ecc'); l.addColorStop(0.6, '#b00d1880'); l.addColorStop(1, '#b00d1800'); g.save(); g.globalAlpha = p; g.scale(1, (a.h / 2 + 9) / w); g.beginPath(); g.arc(0, 0, w, 0, 7); g.fillStyle = l; g.fill(); g.restore();
      for (const d of [-1, 1]) {
        g.save(); g.globalAlpha = Math.min(1, p * 1.4); g.translate(d * (w - 5), -a.h / 2 - 2 - (1 - p) * 14); g.rotate(Math.sin(t / 700 + d) * 0.09); line(g, 0, -4, 0, 2, '#ffd878', 0.3);
        fillRound(g, -2, 1.6, 4, 1.1, 0.4, '#e8b64a'); g.beginPath(); g.ellipse(0, 6.4, 5, 4.2, 0, 0, 7); const lg = g.createRadialGradient(0, 6.4, 0.5, 0, 6.4, 5); lg.addColorStop(0, '#ff7a4a'); lg.addColorStop(1, '#d3121e'); g.fillStyle = lg; g.shadowColor = '#ff5030'; shade(g, 18); g.fill(); g.shadowBlur = 0;
        g.strokeStyle = '#ffd87899'; g.lineWidth = 0.2; for (const e of [1.6, 3.4]) { g.beginPath(); g.ellipse(0, 6.4, e, 4.2, 0, 0, 7); g.stroke(); } fillRound(g, -2, 10, 4, 1.1, 0.4, '#e8b64a'); for (let i = -1; i <= 1; i++) line(g, i * 0.9, 11, i * 0.9 + Math.sin(t / 500 + i) * 0.4, 15.4, '#ffcf5a', 0.3); g.restore();
      }
    }, a);
  } },
  birthday: { intro: 1200, build(k) {
    const colors = ['#ff5a7a', '#ffc02e', '#4fc3ff', '#7fdc6a', '#a97bff'];
    const a = k.text(0, { size: 13, font: 'font_kuaile', in: 'drop_in', ms: 1100, loop: 'bounce', loopMs: 1500, style: { letterSpacing: 0.05, gradient: { angle: 0, stops: colors.map((color, i) => ({ offset: i / 4, color })) }, strokes: [stroke('#ffffff', 0.09)], shadow: { color: '#3b2a6b', opacity: 0.5, blur: 0.2, distance: 0.07, angle: 90 } } });
    const b = k.text(1, { size: 4.6, font: 'font_fredoka', in: 'wave_in', at: 600, ms: 800, style: { letterSpacing: 0.16, shadow: softShadow } }); b.y = a.h / 2 + b.h / 2 + 1.8;
    const w = a.w / 2 + 11, h = a.h / 2 + 12;
    k.shape(-w, -h, w * 2, h * 2, { ms: 900 }, (g, { t, p }) => {
      [-1, -0.8, 0.82, 1].forEach((x, i) => { const y = (1 - p) * 30 + Math.sin(t / 620 + i * 1.6) * 0.9 - (i % 2 ? 3.5 : -1), bx = x * (w - 5); g.save(); g.globalAlpha = Math.min(1, p * 1.5); g.translate(bx, y - 4); g.beginPath(); g.moveTo(0, 5); g.quadraticCurveTo(1.4, 9, 0, 14); g.strokeStyle = '#ffffffaa'; g.lineWidth = 0.22; g.stroke(); g.beginPath(); g.ellipse(0, 0, 4.1, 5, 0, 0, 7); g.fillStyle = colors[(i * 2 + 1) % 5]!; g.fill(); g.beginPath(); g.moveTo(-0.7, 5.7); g.lineTo(0, 4.8); g.lineTo(0.7, 5.7); g.fill(); g.beginPath(); g.ellipse(-1.4, -1.9, 0.8, 1.4, 0.5, 0, 7); g.fillStyle = '#ffffff99'; g.fill(); g.restore(); });
      for (let i = 0; i < 26; i++) { const q = (t / (2400 + hash(i) * 1800) + hash(i, 1)) % 1; g.save(); g.globalAlpha = p * Math.min(1, (1 - q) * 4, q * 6); g.translate((hash(i, 2) - 0.5) * w * 2 + Math.sin(t / 400 + i) * 1.4, -h + q * h * 2); g.rotate(t / 300 + i); g.fillStyle = colors[i % 5]!; g.fillRect(-0.7, -0.35 * Math.cos(t / 160 + i), 1.4, 0.7 * Math.cos(t / 160 + i)); g.restore(); }
    }, a);
  } },
  christmas: { intro: 1500, build(k) {
    const a = k.text(0, { size: 13, font: 'font_pacifico', in: 'wipe_in', at: 250, ms: 1000, style: { lineHeight: 1.35, shadow: { color: '#0b2a1a', opacity: 0.6, blur: 0.25, distance: 0.06, angle: 90 } } });
    const b = k.text(1, { size: 4.4, font: 'font_wenkai', in: 'rise_in', at: 900, ms: 600, color: '#ffe9b0', style: { letterSpacing: 0.2, shadow: softShadow } });
    const y = a.h / 2 + 1.4; b.y = y + b.h / 2 + 4; const w = a.w / 2 + 6, h = a.h / 2 + 8;
    k.shape(-11, y - 2.5, 22, 5, { at: 600, ms: 800 }, (g, { p }) => {
      for (const d of [-1, 1]) { line(g, d * 1.4, y, d * (1.4 + 8.6 * p), y - 0.7 * p, '#7a5a3a', 0.28); for (let i = 0; i < 5; i++) { const q = Math.max(0, Math.min(1, p * 2 - i * 0.18)), x = d * (2 + i * 1.75), yy = y - (0.7 * Math.abs(x)) / 10; for (const up of [-1, 1]) leaf(g, x, yy, d > 0 ? up * 0.75 : Math.PI - up * 0.75, 2.5 * q, up > 0 ? '#1f7a44' : '#3fa862'); } }
      [[-1, 0.3], [1, 0.5], [0, -0.8]].forEach(([x, dy], i) => { const s = back(p * 2 - 0.5 - i * 0.15); g.beginPath(); g.arc(x!, y + dy!, Math.max(0, 0.95 * s), 0, 7); g.fillStyle = '#e02b3c'; g.fill(); g.beginPath(); g.arc(x! - 0.3, y + dy! - 0.3, Math.max(0, 0.25 * s), 0, 7); g.fillStyle = '#ffffffcc'; g.fill(); });
    });
    k.shape(-w, -h, w * 2, h * 2 + 4, { ms: 600 }, (g, { t, p }) => { for (let i = 0; i < 34; i++) { const q = (t / (4200 + hash(i) * 3500) + hash(i, 1)) % 1; g.globalAlpha = p * Math.min(1, q * 6, (1 - q) * 5) * (0.5 + hash(i, 4) * 0.5); g.beginPath(); g.arc((hash(i, 2) - 0.5) * w * 2 + Math.sin(t / 900 + i) * 1.6, -h + q * (h * 2 + 4), 0.25 + hash(i, 3) * 0.55, 0, 7); g.fillStyle = '#ffffff'; g.fill(); } }, a);
  } },
  wedding: { intro: 1900, build(k) {
    const a = k.text(0, { size: 13, font: 'font_great_vibes', in: 'wipe_in', at: 500, ms: 1200, style: { lineHeight: 1.3, shadow: softShadow } }), b = k.text(1, { size: 3.6, font: 'font_playfair', in: 'spread_in', at: 1100, ms: 800, style: { letterSpacing: 0.3, shadow: softShadow } }); b.y = a.h / 2 + b.h / 2 + 1.6;
    const w = Math.max(a.w / 2 + 7, 24), top = -a.h / 2 - 5.5, bottom = b.y + b.h / 2 + 5.5;
    for (const [y, d] of [[top, 1], [bottom, -1]] as const) k.shape(-w, y - 3, w * 2, 6, { ms: 1200, easing: 'easeInOut' }, (g, { p }) => {
      g.lineCap = 'round'; for (const s of [-1, 1]) { const c = new Path2D(); c.moveTo(0, y); c.bezierCurveTo(s * w * 0.35, y - d * 3, s * w * 0.65, y + d * 3, s * w, y); strokePart(g, c, w * 1.08, p, '#ffffff', 0.25);
        for (let i = 1; i < 9; i++) { const u = i / 9, q = Math.max(0, Math.min(1, (p - u) * 6)); if (!q) continue; const m = 1 - u, x = 3 * m * m * u * s * w * 0.35 + 3 * m * u * u * s * w * 0.65 + u ** 3 * s * w, yy = y + 3 * m * m * u * -d * 3 + 3 * m * u * u * d * 3; leaf(g, x, yy, (s > 0 ? 0 : Math.PI) + (i % 2 ? 0.8 : -0.8), 2.5 * q * (1 - u * 0.4), i % 2 ? '#ffffff' : '#f3dccb'); } }
      if (p > 0.05) { g.save(); g.translate(0, y); heart(g, 1.1 * Math.min(1, p * 2)); g.fillStyle = '#ffc9c2'; g.fill(); g.restore(); }
    });
  } },

  vlog_script: { intro: 1400, build(k) {
    const a = k.text(0, { size: 13, font: 'font_pacifico', in: 'wipe_in', ms: 900, style: { lineHeight: 1.35, shadow: { ...softShadow, opacity: 0.35 } } }), b = k.text(1, { size: 5.2, font: 'font_longcang', in: 'typewriter', at: 850, ms: 700, style: { letterSpacing: 0.12, shadow: softShadow } });
    const y = a.h / 2 + 0.6, w = a.w * 0.8; b.y = y + b.h / 2 + 2.6;
    k.shape(-w / 2, y - 1, w, 2, { at: 600, ms: 700, easing: 'easeInOut' }, (g, { p }) => { const c = new Path2D(), n = Math.max(4, Math.round(w / 5)); c.moveTo(-w / 2, y); for (let i = 0; i < n; i++) { const x = -w / 2 + (w * i) / n, d = w / n; c.quadraticCurveTo(x + d / 2, y + (i % 2 ? 1.6 : -1.6), x + d, y); } g.lineCap = 'round'; strokePart(g, c, w * 1.15, p, '#ffd84a', 0.7); });
  } },
  film_date: { intro: 300, build(k) {
    k.text(0, { size: 6.4, font: 'font_orbitron', in: 'neon_on', ms: 600, color: '#ffb04a', style: { bold: false, letterSpacing: 0.12, glow: { color: '#ff5a00', intensity: 0.85, radius: 0.5 } } });
  } },
  music_card: { intro: 900, build(k) {
    const w = Math.min(66, k.width - 16), h = 19, x = -w / 2, a = k.text(0, { size: 5, in: 'fade_in', at: 350, ms: 400, maxWidth: w - 34, style: { bold: true, align: 'left' } }), b = k.text(1, { size: 3.1, in: 'fade_in', at: 450, ms: 400, color: '#c9ced8', maxWidth: w - 34, style: { align: 'left' } });
    left(a, x + 20, -4.2); left(b, x + 20, 0.9);
    k.shape(x, -h / 2, w, h, { ms: 550 }, (g, { t, p, duration }) => {
      g.globalAlpha = p; g.translate(0, (1 - p) * 6); g.shadowColor = '#00000077'; shade(g, 26); fillRound(g, x, -h / 2, w, h, 3, '#1c1f29e6'); g.shadowBlur = 0;
      g.save(); g.translate(x + 9.8, 0); g.rotate(t / 1400); g.beginPath(); g.arc(0, 0, 7.4, 0, 7); g.fillStyle = '#0a0b0e'; g.fill(); for (let r = 6.8; r > 3.4; r -= 0.55) { g.beginPath(); g.arc(0, 0, r, 0, 7); g.strokeStyle = '#ffffff18'; g.lineWidth = 0.14; g.stroke(); }
      for (const s of [0, Math.PI]) { g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, 7.2, s - 0.25, s + 0.25); g.closePath(); g.fillStyle = '#ffffff1c'; g.fill(); } g.beginPath(); g.arc(0, 0, 3.1, 0, 7); g.fillStyle = hGradient(g, -3, 3, '#ff8a5a', '#ff4d8d'); g.fill(); g.beginPath(); g.arc(1.5, -1, 0.55, 0, 7); g.fillStyle = '#ffffffaa'; g.fill(); g.beginPath(); g.arc(0, 0, 0.55, 0, 7); g.fillStyle = '#0a0b0e'; g.fill(); g.restore();
      const px = x + 20, pw = w - 24, q = Math.min(1, t / duration); fillRound(g, px, 5.4, pw, 0.7, 0.35, '#ffffff33'); fillRound(g, px, 5.4, pw * q, 0.7, 0.35, '#ff6f91'); g.beginPath(); g.arc(px + pw * q, 5.75, 0.95, 0, 7); g.fillStyle = '#ffffff'; g.fill();
      for (let i = 0; i < 5; i++) { const v = 0.8 + 3.4 * Math.abs(Math.sin(t / (170 + i * 37) + i * 1.3)); fillRound(g, x + w - 10.5 + i * 1.4, -2.6 - v / 2, 0.8, v, 0.4, '#ff8aa5'); }
    }, a);
  } },
  food_label: { intro: 1200, build(k) {
    const a = k.text(0, { size: 9.6, font: 'font_mashan', in: 'zoom_in', at: 350, ms: 500, color: '#fff3da', style: { lineHeight: 1.1 } }), cream = '#ffe1a8';
    const r = Math.max(17, a.w / 2 + 5);
    const up = k.text(1, { size: 3.3, font: 'font_alfa', in: 'fade_in', at: 600, ms: 400, color: cream, style: { letterSpacing: 0.14, curve: 105, maxWidth: null } }), dn = k.text(2, { size: 3.3, font: 'font_huangyou', in: 'fade_in', at: 750, ms: 400, color: cream, style: { letterSpacing: 0.16, curve: -80, maxWidth: null } });
    up.y = -r * 0.66 + up.h / 2 - 1.5; dn.y = r * 0.66 - dn.h / 2 + 1.5;
    k.shape(-r - 1.5, -r - 1.5, r * 2 + 3, r * 2 + 3, { ms: 550 }, (g, { t, p }) => {
      const s = back(t / 480) * Math.min(1, p * 3); g.scale(s, s); g.rotate((1 - Math.min(1, t / 480)) * -0.8); g.shadowColor = '#00000066'; shade(g, 20, 5); g.beginPath(); for (let i = 0; i <= 72; i++) { const d = (i / 72) * Math.PI * 2, q = r + 1.1 + Math.cos(d * 24) * 0.45; g.lineTo(Math.cos(d) * q, Math.sin(d) * q); } g.fillStyle = '#a3271c'; g.fill(); g.shadowColor = 'transparent';
      for (const [q, w] of [[r - 0.6, 0.35], [r - 1.6, 0.18]] as const) { g.beginPath(); g.arc(0, 0, q, 0, 7); g.strokeStyle = cream; g.lineWidth = w; g.stroke(); }
      for (const d of [-1, 1]) { g.save(); g.translate(d * (r - 3.2), 0); star(g, 1, 0.42, 5); g.fillStyle = cream; g.fill(); g.restore(); }
    }, a);
  } },
};
