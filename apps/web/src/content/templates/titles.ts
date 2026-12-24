import { hash } from '../text/animations.ts';
import type { Canvas2D } from '../text/paint.ts';
import { around, fillRound, hGradient, line, shade, strokePart, type TemplateDef } from './kit.ts';

const stroke = (color: string, width: number) => ({ color, width, opacity: 1 });
const softShadow = { color: '#000000', opacity: 0.62, blur: 0.3, distance: 0.04, angle: 90 };

export const titleTemplates: Record<string, TemplateDef> = {
  clean: { intro: 1300, build(k) {
    const a = k.text(0, { size: 12, font: 'font_sans_black', in: 'rise_in', ms: 900, style: { shadow: softShadow, letterSpacing: 0.04 } });
    const b = k.text(1, { size: 3.4, font: 'font_montserrat', in: 'spread_in', at: 450, ms: 850, style: { letterSpacing: 0.35, shadow: softShadow } });
    b.y = a.h / 2 + 4.5 + b.h / 2;
    const w = Math.max(14, Math.min(24, a.w * 0.4)), y = a.h / 2 + 2;
    k.shape(-w / 2, y - 0.3, w, 0.6, { at: 300, ms: 700 }, (g, { p }) => fillRound(g, (-w / 2) * p, y - 0.25, w * p, 0.5, 0.25, '#ffffff'));
  } },
  split: { intro: 1200, build(k) {
    const a = k.text(0, { size: 9.5, font: 'font_sans_black', in: 'roll_in', at: 250, ms: 750, out: 'roll_out', style: { lineHeight: 1.25, shadow: softShadow } });
    const b = k.text(1, { size: 9.5, font: 'font_sans_black', in: 'roll_in', at: 420, ms: 750, out: 'roll_out', color: '#43e6d0', style: { lineHeight: 1.25, shadow: softShadow } });
    const w = Math.max(a.w, b.w) + 4;
    a.y = -a.h / 2 - 1.4; b.y = b.h / 2 + 1.4;
    k.shape(-w / 2, -0.35, w, 0.7, { ms: 600 }, (g, { p }) => fillRound(g, (-w / 2) * p, -0.35, w * p, 0.7, 0, '#ffffff'));
  } },
  frame: { intro: 1500, build(k) {
    const a = k.text(0, { size: 10, font: 'font_serif_black', in: 'blur_in', at: 500, ms: 900, style: { letterSpacing: 0.12, shadow: softShadow } });
    const b = k.text(1, { size: 3.5, font: 'font_montserrat', in: 'fade_in', at: 1000, ms: 500, style: { letterSpacing: 0.4, shadow: softShadow } });
    b.y = a.h / 2 + b.h / 2 + 0.6;
    const w = Math.max(a.w, b.w) + 14, top = -a.h / 2 - 4, h = b.y + b.h / 2 + 4 - top;
    k.shape(-w / 2, top, w, h, { ms: 1100, easing: 'easeInOut' }, (g, { p }) => {
      const path = new Path2D(); path.moveTo(0, top); path.lineTo(w / 2, top); path.lineTo(w / 2, top + h); path.lineTo(0, top + h);
      for (const s of [1, -1]) { g.save(); g.scale(s, 1); strokePart(g, path, w + h, p, '#ffffff', 0.55); g.restore(); }
    });
  } },
  number: { intro: 1100, build(k) {
    const n = k.text(0, { size: 20, font: 'font_archivo', in: 'slide_up_in', ms: 650, color: '#ffffff00', style: { strokes: [stroke('#ffd84a', 0.026)], maxWidth: null, lineHeight: 1, shadow: softShadow } });
    const a = k.text(1, { size: 7.6, font: 'font_sans_black', in: 'roll_in', at: 300, ms: 700, maxWidth: 58, style: { align: 'left', shadow: softShadow } });
    const b = k.text(2, { size: 3.4, in: 'fade_in', at: 600, ms: 500, color: '#f2f4f7', maxWidth: 58, style: { align: 'left', shadow: softShadow } });
    n.x = -n.w / 2 - 3; a.x = a.w / 2 + 3; b.x = b.w / 2 + 3;
    const total = a.h + b.h + 0.8; a.y = -total / 2 + a.h / 2; b.y = total / 2 - b.h / 2;
    k.shape(-0.3, -8, 0.6, 16, { at: 150, ms: 600 }, (g, { p }) => fillRound(g, -0.3, -8 * p, 0.6, 16 * p, 0.3, '#ffd84a'));
  } },
  magazine: { intro: 1500, build(k) {
    const a = k.text(0, { size: 23, font: 'font_playfair', in: 'fade_in', ms: 1000, style: { bold: true, letterSpacing: -0.02, lineHeight: 1, shadow: { ...softShadow, opacity: 0.3 } } });
    const b = k.text(1, { size: 5, font: 'font_serif', in: 'rise_in', at: 500, ms: 800, style: { letterSpacing: 0.2, shadow: softShadow } });
    const c = k.text(2, { size: 3.2, font: 'font_montserrat', in: 'fade_in', at: 900, ms: 500, style: { letterSpacing: 0.3, shadow: softShadow } });
    b.y = a.h / 2 + b.h / 2 - 1; c.y = -a.h / 2 - 1.6;
    const y = b.y + b.h / 2 + 1.4, w = b.w;
    k.shape(-w / 2, y, w, 0.3, { at: 800, ms: 700 }, (g, { p }) => line(g, (-w / 2) * p, y, (w / 2) * p, y, '#ffffff', 0.25));
  } },
  gradient_block: { intro: 1000, build(k) {
    const a = k.text(0, { size: 8.6, font: 'font_sans_black', in: 'slide_left_in', at: 260, ms: 550, style: { italic: true, lineHeight: 1.1 } });
    const b = k.text(1, { size: 3.8, font: 'font_sans', in: 'slide_left_in', at: 480, ms: 500, color: '#1a1a2b', style: { bold: true, lineHeight: 1.2 } });
    const w = a.w + 12, h = a.h + 4.4, w2 = b.w + 7, h2 = b.h + 2, s = 0.22;
    b.y = h / 2 + h2 / 2 - 0.6; b.x = -w / 2 + w2 / 2 + 6;
    const skewed = (g: Canvas2D, x: number, y: number, bw: number, bh: number, p: number, fill: string | CanvasGradient) => { const o = bh * s; g.beginPath(); g.moveTo(x + o, y); g.lineTo(x + o + bw * p, y); g.lineTo(x + bw * p, y + bh); g.lineTo(x, y + bh); g.closePath(); g.fillStyle = fill; g.fill(); };
    k.shape(-w / 2, -h / 2, w + h * s, h, { ms: 550 }, (g, { p }) => { skewed(g, -w / 2 + 1.2, -h / 2 + 1.2, w, h, p, '#1a1a2b55'); skewed(g, -w / 2, -h / 2, w, h, p, hGradient(g, -w / 2, w / 2, '#ff3d81', '#ff7a3d', '#ffc23d')); }, a);
    k.shape(b.x - w2 / 2, b.y - h2 / 2, w2 + h2 * s, h2, { at: 320, ms: 450 }, (g, { p }) => skewed(g, b.x - w2 / 2, b.y - h2 / 2, w2, h2, p, '#ffffff'), a);
  } },
  impact: { intro: 650, build(k) {
    const a = k.text(0, { size: 17, font: 'font_sans_black', in: 'slam_in', ms: 480, out: 'burst_out', loop: 'heartbeat', loopMs: 900, style: { lineHeight: 1.05, italic: true, gradient: { angle: 90, stops: [{ offset: 0.1, color: '#fff7c2' }, { offset: 0.55, color: '#ffb300' }, { offset: 0.95, color: '#ff4d00' }] }, strokes: [stroke('#3b0a00', 0.05), stroke('#ffffff', 0.025)], shadow: { color: '#1a0400', opacity: 1, blur: 0, distance: 0.09, angle: 60 } } });
    const rx = a.w / 2 + 5, ry = a.h / 2 + 4;
    k.shape(-rx - 9, -ry - 7, rx * 2 + 18, ry * 2 + 14, { at: 260, ms: 420 }, (g, { p, t }) => {
      const q = Math.min(1, (t - 260) / 420), fade = Math.max(0, 1 - Math.max(0, (t - 500) / 500));
      g.globalAlpha = fade * p; g.lineCap = 'round';
      for (let i = 0; i < 26; i++) { const n = (i / 26) * Math.PI * 2 + hash(i) * 0.12, l = 3 + hash(i, 2) * 5, s = q * 2, c = Math.cos(n), v = Math.sin(n); line(g, c * (rx + s), v * (ry + s), c * (rx + s + l * q), v * (ry + s + l * q), i % 3 ? '#ffffff' : '#ffd23d', 0.5 + hash(i, 3) * 0.6); }
    }, a);
  } },
  outline_echo: { intro: 1000, build(k) {
    const style = { lineHeight: 0.98, letterSpacing: 0.01 };
    const main = k.text(0, { size: 15, font: 'font_anton', in: 'roll_in', ms: 650, out: 'roll_out', color: '#ffffff', style });
    for (const [i, dir] of [[1, -1], [1, 1], [2, -1], [2, 1]] as const) {
      const e = k.text(k.slot(0), { size: 15, font: 'font_anton', in: 'slide_up_in', at: 200 + i * 160, ms: 500, color: '#ffffff00', style: { ...style, strokes: [stroke(i === 1 ? '#ffffffcc' : '#ffffff66', 0.012)] } });
      e.y = dir * main.h * i;
    }
  } },
  neon_sign: { intro: 1500, build(k) {
    const pink = '#ff4fa3', blue = '#46e7ff';
    const a = k.text(0, { size: 11, font: 'font_kuaile', in: 'neon_on', at: 500, ms: 900, loop: 'neon_flicker', loopMs: 2600, color: '#fff2f8', style: { letterSpacing: 0.08, glow: { color: pink, intensity: 0.95, radius: 0.55 }, strokes: [stroke(pink, 0.018)] } });
    const b = k.text(1, { size: 4, font: 'font_righteous', in: 'neon_on', at: 800, ms: 700, color: '#eafcff', style: { letterSpacing: 0.14, glow: { color: blue, intensity: 0.95, radius: 0.7 } } });
    b.y = a.h / 2 + b.h / 2 + 0.4;
    const w = Math.max(a.w, b.w) + 13, top = -a.h / 2 - 3.4, h = b.y + b.h / 2 + 3.2 - top;
    k.shape(-w / 2 - 2, top - 2, w + 4, h + 4, { ms: 700 }, (g, { t, p }) => {
      const on = t > 480 || hash(Math.floor(t / 60)) > 0.5 ? 1 : 0.15;
      g.globalAlpha = p * on; g.lineJoin = 'round';
      for (const [d, c] of [[0, blue], [1.8, pink]] as const) {
        g.beginPath(); g.roundRect(-w / 2 + d, top + d, w - d * 2, h - d * 2, 4.5 - d);
        g.shadowColor = c; shade(g, 26); g.strokeStyle = c; g.lineWidth = 0.9; g.stroke(); g.stroke(); g.shadowBlur = 0; g.strokeStyle = '#ffffff'; g.lineWidth = 0.32; g.stroke();
      }
    }, a);
  } },

  cinema: { intro: 2300, build(k) {
    const gold = { angle: 90, stops: [{ offset: 0, color: '#fff6dc' }, { offset: 0.5, color: '#e8c98a' }, { offset: 1, color: '#a97b3a' }] };
    const a = k.text(0, { size: 9.6, font: 'font_cinzel', in: 'spread_in', ms: 1900, out: 'blur_out', style: { letterSpacing: 0.18, bold: true, gradient: gold, shadow: { ...softShadow, opacity: 0.7 } } });
    const b = k.text(1, { size: 5.8, font: 'font_serif', in: 'fade_in', at: 1000, ms: 900, style: { letterSpacing: 0.5, shadow: softShadow } });
    const c = k.text(2, { size: 3.3, font: 'font_serif', in: 'fade_in', at: 1500, ms: 800, color: '#f1ead8', style: { letterSpacing: 0.24, bold: true, shadow: softShadow } });
    b.y = a.h / 2 + b.h / 2 + 3.4; c.y = b.y + b.h / 2 + c.h / 2 + 0.8;
    const y = a.h / 2 + 1.4, w = Math.min(a.w * 0.8, 60);
    k.shape(-w / 2, y - 0.2, w, 0.4, { at: 600, ms: 1300 }, (g, { p }) => { g.globalAlpha = p; fillRound(g, (-w / 2) * p, y - 0.12, w * p, 0.24, 0, hGradient(g, -w / 2, w / 2, '#e8c98a00', '#f3dcab', '#e8c98a00')); });
  } },
  documentary: { intro: 1500, build(k) {
    const a = k.text(0, { size: 10.5, font: 'font_serif_black', in: 'blur_in', at: 400, ms: 1000, style: { letterSpacing: 0.1, align: 'left', shadow: softShadow } });
    const b = k.text(1, { size: 4, font: 'font_serif', in: 'fade_in', at: 900, ms: 600, color: '#f6f1e6', style: { letterSpacing: 0.16, align: 'left', shadow: softShadow } });
    const h = a.h + b.h + 1; a.x = a.w / 2; b.x = b.w / 2; a.y = -h / 2 + a.h / 2; b.y = h / 2 - b.h / 2;
    k.shape(-4, -h / 2, 0.7, h, { ms: 700 }, (g, { p }) => fillRound(g, -4, -h / 2, 1, h * p, 0, '#f4523f'));
  } },
  countdown: { intro: 0, build(k) {
    const from = Math.max(1, Math.min(10, parseInt(k.slot(0), 10) || 3)), r = 21;
    const digits = Array.from({ length: from }, (_, i) => k.text(String(from - i), { size: 24, font: 'font_archivo', color: '#1b1712', style: { lineHeight: 1 } }));
    for (const d of digits) { d.in = { id: 'fade_in', at: Infinity, ms: 1 }; }
    k.shape(-r - 2, -r - 2, r * 2 + 4, r * 2 + 4, { ms: 1 }, (g, { t, duration, p }) => {
      const each = duration / from, i = Math.min(from - 1, Math.floor(t / each)), q = (t - i * each) / each, jitter = (hash(Math.floor(t / 80)) - 0.5) * 0.25;
      g.globalAlpha = p; g.translate(jitter, jitter * 0.6);
      g.beginPath(); g.arc(0, 0, r + 1.6, 0, 7); g.fillStyle = '#e9dfc9'; g.fill();
      g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r + 1.6, -Math.PI / 2, -Math.PI / 2 + q * Math.PI * 2); g.closePath(); g.fillStyle = '#a89c84'; g.fill();
      line(g, -r - 1.6, 0, r + 1.6, 0, '#2b2620', 0.3); line(g, 0, -r - 1.6, 0, r + 1.6, '#2b2620', 0.3);
      for (const rr of [r, r - 3]) { g.beginPath(); g.arc(0, 0, rr, 0, 7); g.strokeStyle = '#2b2620'; g.lineWidth = 0.5; g.stroke(); }
      const a = -Math.PI / 2 + q * Math.PI * 2; line(g, 0, 0, Math.cos(a) * (r + 1.6), Math.sin(a) * (r + 1.6), '#2b2620', 0.5);
      const n = digits[i]!.layout.glyphs, s = digits[i]!.layout.size, scale = 24 / s;
      g.scale(scale, scale); g.fillStyle = '#1b1712'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      for (const gl of n) { g.font = gl.style.font; g.fillText(gl.ch, gl.x, gl.y + s * 0.37); }
    });
  } },
  terminal: { intro: 2400, build(k) {
    const w = Math.min(74, k.width - 8), left = -w / 2 + 4;
    const a = k.text(0, { size: 4, font: 'font_space_mono', in: 'typewriter', at: 500, ms: 1100, maxWidth: w - 13, color: '#e8f0ff', style: { align: 'left' } });
    const b = k.text(1, { size: 4, font: 'font_space_mono', in: 'typewriter', at: 1750, ms: 650, loop: undefined, maxWidth: w - 9, color: '#5dffa8', style: { align: 'left' } });
    const top = -a.h / 2 - 8.5; a.x = left + 4.5 + a.w / 2; b.y = a.h / 2 + b.h / 2 + 1; b.x = left + b.w / 2;
    const h = b.y + b.h / 2 + 4 - top;
    k.shape(-w / 2, top, w, h, { ms: 450 }, (g, { p, t }) => {
      g.globalAlpha = p; around(g, 0, top + h / 2, 0.9 + 0.1 * p);
      g.shadowColor = '#000000aa'; shade(g, 30); fillRound(g, -w / 2, top, w, h, 2, '#10141ff2'); g.shadowBlur = 0;
      g.beginPath(); g.roundRect(-w / 2, top, w, 5, [2, 2, 0, 0]); g.fillStyle = '#232a3b'; g.fill();
      ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => { g.beginPath(); g.arc(-w / 2 + 3 + i * 2.6, top + 2.5, 0.8, 0, 7); g.fillStyle = c; g.fill(); });
      if (t > 350) { const y = a.y - a.h / 2 + 2.4; g.beginPath(); g.moveTo(left, y - 1.2); g.lineTo(left + 1.5, y); g.lineTo(left, y + 1.2); g.strokeStyle = '#ff6ac1'; g.lineWidth = 0.5; g.lineCap = g.lineJoin = 'round'; g.stroke(); }
    }, a);
  } },
  cyber: { intro: 1000, build(k) {
    const o = { size: 12, font: 'font_orbitron', in: 'glitch_in', ms: 700, out: 'glitch_out', loop: 'glitch', loopMs: 2200, style: { bold: true, italic: true } } as const;
    const cyan = k.text(k.slot(0), { ...o, color: '#00f0ffcc' }), red = k.text(k.slot(0), { ...o, color: '#ff2a6dcc' }), a = k.text(0, { ...o, color: '#fcee0a' });
    cyan.x = -0.7; cyan.y = -0.25; red.x = 0.7; red.y = 0.25;
    const b = k.text(1, { size: 3.6, font: 'font_sans', in: 'scramble_in', at: 500, ms: 700, out: 'glitch_out', color: '#05070d', style: { bold: true, letterSpacing: 0.3 } });
    b.y = a.h / 2 + b.h / 2 + 1.6;
    const w = b.w + 6, h = b.h + 1.4;
    k.shape(-w / 2, b.y - h / 2, w, h, { at: 350, ms: 300 }, (g, { p }) => { g.beginPath(); const x = -w / 2, y = b.y - h / 2; g.moveTo(x, y); g.lineTo(x + w * p, y); g.lineTo(x + w * p, y + h * 0.55); g.lineTo(x + w * p - 1.4 * p, y + h); g.lineTo(x, y + h); g.closePath(); g.fillStyle = '#00f0ff'; g.fill(); }, b);
    k.shape(-a.w / 2, -a.h / 2, a.w, a.h, { ms: 300 }, (g, { t, p }) => { g.globalCompositeOperation = 'destination-out'; g.globalAlpha = 0.28 * p; for (let y = -a.h / 2 + ((t / 90) % 0.9); y < a.h / 2; y += 0.9) g.fillRect(-a.w / 2 - 3, y, a.w + 6, 0.3); });
  } },
  credits: { intro: 1800, build(k) {
    const a = k.text(0, { size: 12, font: 'font_bebas', in: 'spread_in', ms: 1400, out: 'spread_out', style: { letterSpacing: 0.3, shadow: softShadow } });
    const b = k.text(1, { size: 4.2, font: 'font_serif', in: 'line_in', at: 900, ms: 900, style: { letterSpacing: 0.25, lineHeight: 1.7, shadow: softShadow } });
    b.y = a.h / 2 + b.h / 2 + 2.4;
    const y = a.h / 2 + 0.8;
    k.shape(-10, y - 1, 20, 2, { at: 700, ms: 700 }, (g, { p }) => { line(g, -10 * p, y, -1.6, y, '#ffffffbb', 0.22); line(g, 1.6, y, 10 * p, y, '#ffffffbb', 0.22); g.save(); g.translate(0, y); g.rotate(Math.PI / 4); g.fillStyle = '#ffffff'; const s = 0.9 * p; g.fillRect(-s / 2, -s / 2, s, s); g.restore(); });
  } },
};
