import type { Canvas2D } from '../text/paint.ts';
import { ease } from '@opencut/core';
import { around, fillRound, hGradient, line, shade, type Kit, type TemplateDef, type TextNode } from './kit.ts';

const stroke = (color: string, width: number) => ({ color, width, opacity: 1 });
const softShadow = { color: '#000000', opacity: 0.62, blur: 0.3, distance: 0.04, angle: 90 };
/** 文字左对齐到 x */
const left = (n: TextNode, x: number, y: number) => { n.x = x + n.w / 2; n.y = y; };
const back = (t: number) => ease('backOut', Math.max(0, Math.min(1, t)));
const span = (t: number, from: number, ms: number) => Math.max(0, Math.min(1, (t - from) / ms));

function bubble(g: Canvas2D, x: number, y: number, w: number, h: number, r: number, tail: [number, number, number]): void {
  const [tx, tipX, tipY] = tail, b = y + h;
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, b, r); g.arcTo(x + w, b, x, b, r);
  g.lineTo(tx + 3, b); g.quadraticCurveTo(tx + 1, b + 1.5, tipX, tipY); g.quadraticCurveTo(tx - 1.5, b + 1.5, tx - 2.4, b);
  g.arcTo(x, b, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

export const barTemplates: Record<string, TemplateDef> = {
  lower_name: { intro: 900, build(k) {
    const a = k.text(0, { size: 7.4, font: 'font_sans_black', in: 'roll_in', at: 280, ms: 500, color: '#10131a' });
    const b = k.text(1, { size: 4, in: 'slide_left_in', at: 480, ms: 450, style: { bold: true, letterSpacing: 0.08 } });
    const wa = a.w + 7, wb = b.w + 7, ha = a.h + 1.8, hb = b.h + 1.8; left(a, 3.5, 0); left(b, 3.5, ha / 2 + hb / 2);
    k.shape(0, -ha / 2, wa, ha, { ms: 450 }, (g, { p }) => fillRound(g, 0, -ha / 2, wa * p, ha, 0, '#ffffff'), a);
    k.shape(0, ha / 2, wb, hb, { at: 220, ms: 450 }, (g, { p }) => fillRound(g, 0, ha / 2, wb * p, hb, 0, hGradient(g, 0, wb, '#1b6dff', '#22b8ff')), a);
    k.shape(-1.2, -ha / 2, 1.2, ha + hb, { ms: 350 }, (g, { p }) => { const h = (ha + hb) * p; fillRound(g, -1.2, -ha / 2, 1.2, h, 0, '#ffc62b'); }, a);
  } },
  lower_news: { intro: 1000, build(k) {
    const max = Math.min(96, k.width - 14);
    const tag = k.text(0, { size: 4.6, font: 'font_sans_black', in: 'zoom_in', at: 180, ms: 300 });
    const a = k.text(1, { size: 5, font: 'font_sans_black', in: 'wipe_in', at: 380, ms: 500, color: '#12151c', maxWidth: max - tag.w - 12, style: { align: 'left' } });
    const b = k.text(2, { size: 3.1, in: 'slide_up_in', at: 650, ms: 400, color: '#ffffff', maxWidth: max - 8, style: { align: 'left' } });
    const tw = tag.w + 5, h = Math.max(a.h, tag.h) + 2.2, w = Math.max(tw + a.w + 7, b.w + 7), hb = b.h + 1.7;
    tag.x = tw / 2; left(a, tw + 3, 0); left(b, 3, h / 2 + hb / 2);
    k.shape(0, -h / 2, w, h, { at: 150, ms: 480 }, (g, { p }) => fillRound(g, 0, -h / 2, w * p, h, 0, '#f7f8fa'), tag);
    k.shape(0, h / 2, w, hb, { at: 420, ms: 420 }, (g, { p }) => { g.beginPath(); g.rect(0, h / 2, w, hb); g.clip(); fillRound(g, 0, h / 2 - hb * (1 - p), w, hb, 0, '#0f1b3dee'); }, tag);
    k.shape(0, -h / 2, tw, h, { ms: 320 }, (g, { p }) => { fillRound(g, 0, -h / 2, tw * p, h, 0, '#d81e2c'); }, tag);
  } },
  lower_line: { intro: 900, build(k) {
    const a = k.text(0, { size: 7.4, font: 'font_sans', in: 'slide_left_in', at: 280, ms: 500, style: { bold: true, letterSpacing: 0.08, shadow: softShadow } });
    const b = k.text(1, { size: 3.9, in: 'slide_left_in', at: 420, ms: 500, color: '#e6e9ef', style: { letterSpacing: 0.12, shadow: softShadow } });
    const h = a.h + b.h + 0.6; left(a, 2.6, -h / 2 + a.h / 2); left(b, 2.6, h / 2 - b.h / 2);
    k.shape(0, -h / 2, 0.55, h, { ms: 450 }, (g, { p }) => { const l = g.createLinearGradient(0, -h / 2, 0, h / 2); l.addColorStop(0, '#ffd23d'); l.addColorStop(1, '#ff5a5f'); g.shadowColor = '#00000080'; shade(g, 8); fillRound(g, 0, (-h / 2) * p, 0.9, h * p, 0.45, l); }, a);
    // 名字下方向右伸展、渐隐的细线
    const wide = Math.max(a.w, b.w) + 8; k.shape(0, h / 2 + 1, wide, 0.4, { at: 350, ms: 800 }, (g, { p }) => fillRound(g, 0, h / 2 + 1.2, wide * p, 0.28, 0, hGradient(g, 0, wide, '#ff5a5f', '#ffffffaa', '#ffffff00')));
  } },
  lower_social: { intro: 1000, build(k) {
    const a = k.text(0, { size: 4.6, font: 'font_sans', in: 'fade_in', at: 350, ms: 350, color: '#15171c', style: { bold: true } });
    const b = k.text(1, { size: 2.9, in: 'fade_in', at: 450, ms: 350, color: '#7a808c' });
    const follow = k.text('+ 关注', { size: 3.4, in: 'fade_in', at: 500, ms: 300, style: { bold: true } }), done = k.text('已关注', { size: 3.4, in: 'fade_in', at: 1900, ms: 200, color: '#8a8f99', style: { bold: true } });
    const h = 15, bw = 15, tx = h + 0.5, w = tx + Math.max(a.w, b.w) + 4 + bw + 4, bx = w - bw - 4;
    left(a, tx, -2.3); left(b, tx, 3); follow.x = done.x = bx + bw / 2; follow.out = { id: 'fade_out', at: 0, ms: 1 };
    k.shape(0, -h / 2, w, h, { ms: 500, easing: 'backOut' }, (g, { p, t }) => {
      around(g, w / 2, 0, Math.max(0, p)); g.shadowColor = '#00000066'; shade(g, 24); fillRound(g, 0, -h / 2, w, h, h / 2, '#ffffff'); g.shadowBlur = 0;
      const r = 5.2; g.beginPath(); g.arc(h / 2, 0, r, 0, 7); g.fillStyle = hGradient(g, h / 2 - r, h / 2 + r, '#ff9a5a', '#ff4d7e'); g.fill();
      g.save(); g.beginPath(); g.arc(h / 2, 0, r, 0, 7); g.clip(); g.fillStyle = '#ffffff'; g.beginPath(); g.arc(h / 2, -1.2, 1.9, 0, 7); g.fill(); g.beginPath(); g.ellipse(h / 2, 5, 3.7, 3.7, 0, 0, 7); g.fill(); g.restore();
      const press = 1 - 0.12 * Math.exp(-(((t - 1880) / 90) ** 2)), on = t > 1900;
      around(g, bx + bw / 2, 0, press); fillRound(g, bx, -3.6, bw, 7.2, 3.6, on ? '#eceef2' : '#ff3158');
      follow.in.at = on ? Infinity : 500; done.in.at = 1900;
      if (on) { const q = span(t, 1900, 500); g.globalAlpha = 1 - q; g.beginPath(); g.arc(bx + bw / 2, 0, 4 + q * 7, 0, 7); g.strokeStyle = '#ff3158'; g.lineWidth = 0.5; g.stroke(); }
    }, a);
  } },
  lower_location: { intro: 1000, build(k) {
    const a = k.text(0, { size: 5.6, font: 'font_sans', in: 'wipe_in', at: 420, ms: 550, style: { bold: true, letterSpacing: 0.04, shadow: softShadow } });
    const b = k.text(1, { size: 3.3, font: 'font_space_mono', in: 'typewriter', at: 750, ms: 700, color: '#ffe9d6', style: { shadow: softShadow } });
    const h = a.h + b.h + 0.4; left(a, 9, -h / 2 + a.h / 2); left(b, 9, h / 2 - b.h / 2);
    k.shape(0, -6, 6, 12, { ms: 650 }, (g, { t, p }) => {
      const q = ease('bounceOut', span(t, 0, 650)), y = 5 - (1 - q) * 22;
      g.globalAlpha = Math.min(1, p * 1.5); g.beginPath(); g.ellipse(3, 5.3, 2.4 * q, 0.7 * q, 0, 0, 7); g.fillStyle = '#00000066'; g.fill();
      const ring = (t % 1600) / 1600; if (t > 700) { g.save(); g.globalAlpha = (1 - ring) * p; g.beginPath(); g.ellipse(3, 5.3, 1 + ring * 5, 0.3 + ring * 1.5, 0, 0, 7); g.strokeStyle = '#ff5b4d'; g.lineWidth = 0.35; g.stroke(); g.restore(); }
      g.beginPath(); g.moveTo(3, y); g.bezierCurveTo(2.2, y - 3, -1, y - 4.6, -1, y - 7.2); g.arc(3, y - 7.2, 4, Math.PI, 0); g.bezierCurveTo(7, y - 4.6, 3.8, y - 3, 3, y); g.closePath();
      g.fillStyle = '#ff4b3e'; g.fill(); g.beginPath(); g.arc(3, y - 7.2, 1.6, 0, 7); g.fillStyle = '#ffffff'; g.fill();
    }, a);
  } },
  lower_hud: { intro: 800, build(k) {
    const a = k.text(0, { size: 6, font: 'font_sans', in: 'fade_in', at: 350, ms: 450, style: { bold: true, letterSpacing: 0.15, shadow: softShadow } });
    const b = k.text(1, { size: 3.5, font: 'font_space_mono', in: 'typewriter', at: 500, ms: 700, style: { shadow: softShadow } });
    const w = Math.max(a.w, b.w) + 16, h = a.h + b.h + 13; a.y = -b.h / 2 + 1; b.y = a.y + a.h / 2 + b.h / 2 + 0.6;
    k.shape(-w / 2, -h / 2, w, h, { ms: 450 }, (g, { p, t }) => {
      const s = 1.12 - 0.12 * p; g.globalAlpha = p; g.scale(s, s); g.lineCap = 'square'; g.shadowColor = '#00000088'; shade(g, 6);
      for (const x of [-1, 1]) for (const y of [-1, 1]) { g.beginPath(); g.moveTo((x * w) / 2 - x * 5, (y * h) / 2); g.lineTo((x * w) / 2, (y * h) / 2); g.lineTo((x * w) / 2, (y * h) / 2 - y * 5); g.strokeStyle = '#ffffff'; g.lineWidth = 0.5; g.stroke(); }
      const y = -h / 2 + 3;
      if (Math.floor(t / 600) % 2 === 0) { g.beginPath(); g.arc(-w / 2 + 3.4, y, 0.95, 0, 7); g.fillStyle = '#ff3b30'; g.fill(); }
      g.font = `700 2.4px ${b.layout.glyphs[0]?.style.font.replace(/^.*?px /, '') ?? 'monospace'}`; g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText('REC', -w / 2 + 5.2, y + 0.1);
      const s2 = Math.floor(t / 1000), ff = Math.floor((t % 1000) / 33.4); g.textAlign = 'right'; g.fillText(`00:00:${String(s2).padStart(2, '0')}:${String(ff).padStart(2, '0')}`, w / 2 - 2.4, y + 0.1);
    }, a);
  } },

  bubble_speech: { intro: 500, build(k) {
    const a = k.text(0, { size: 6, font: 'font_kuaile', in: 'fade_in', at: 150, ms: 250, color: '#1d1d1f', maxWidth: 60 });
    const w = a.w + 9, h = a.h + 6;
    k.shape(-w / 2, -h / 2, w, h + 6, { ms: 420 }, (g, { t, p }) => {
      const s = Math.min(back(t / 380), p > 0 ? 9 : 0) * (p < 1 && t > 500 ? p : 1); around(g, -w / 4, h / 2 + 5, s);
      g.shadowColor = '#00000055'; shade(g, 16, 4); bubble(g, -w / 2, -h / 2, w, h, Math.min(h / 2.4, 5), [-w / 4, -w / 4 - 3.4, h / 2 + 5.4]); g.fillStyle = '#ffffff'; g.fill(); g.shadowColor = 'transparent';
      g.strokeStyle = '#1d1d1f'; g.lineWidth = 0.65; g.lineJoin = 'round'; g.stroke();
    }, a);
  } },
  bubble_shout: { intro: 450, build(k) {
    const a = k.text(0, { size: 9, font: 'font_huangyou', in: 'elastic_in', ms: 700, loop: 'shake', loopMs: 420, color: '#e60023', maxWidth: 60, style: { strokes: [stroke('#ffffff', 0.06)] } });
    const rx = a.w / 2 + 8, ry = a.h / 2 + 7;
    k.shape(-rx - 3, -ry - 3, rx * 2 + 6, ry * 2 + 6, { ms: 380 }, (g, { t, p }) => {
      const s = back(t / 340) * Math.min(1, p * 3), wob = Math.sin(t / 45) * 0.6; g.scale(s, s); g.rotate((wob * Math.PI) / 180);
      const star = (e: number) => { g.beginPath(); const n = 22; for (let i = 0; i < n * 2; i++) { const q = (i / (n * 2)) * Math.PI * 2, r = i % 2 ? 0.82 : 1 + ((i * 7) % 5) * 0.035; g.lineTo(Math.cos(q) * (rx + e) * r, Math.sin(q) * (ry + e) * r); } g.closePath(); };
      star(0); g.fillStyle = '#ffe23d'; g.strokeStyle = '#1a1a1a'; g.lineWidth = 1.5; g.lineJoin = 'round'; g.stroke(); g.fill(); star(-2.2); g.fillStyle = '#fffbe0'; g.fill();
    }, a);
  } },
  bubble_thought: { intro: 800, build(k) {
    const a = k.text(0, { size: 5.6, font: 'font_kuaile', in: 'fade_in', at: 520, ms: 350, color: '#3a4358', maxWidth: 56 });
    const w = a.w / 2 + 6, h = a.h / 2 + 4.6;
    k.shape(-w - 3, -h - 2, w * 2 + 6, h * 2 + 13, { ms: 500 }, (g, { t, p }) => {
      const out = Math.min(1, p * 2); g.fillStyle = '#ffffff'; g.shadowColor = '#22335555'; shade(g, 14, 4);
      [[-w * 0.62 - 3, h + 9, 1.2, 0], [-w * 0.55, h + 5.8, 1.9, 130]].forEach(([x, y, r, d]) => { const s = back((t - d!) / 260) * out; g.beginPath(); g.arc(x!, y!, Math.max(0, r! * s), 0, 7); g.fill(); });
      const s = back((t - 280) / 380) * out, n = 9, breathe = 1 + Math.sin(t / 480) * 0.012; if (t < 280) return; around(g, 0, 0, Math.max(0, s) * breathe);
      const cloud = new Path2D(); cloud.ellipse(0, 0, w * 0.93, h * 0.93, 0, 0, 7);
      for (let i = 0; i < n; i++) { const q = (i / n) * Math.PI * 2 + 0.3, r = Math.min(h * 0.62, w * 0.5) * (0.85 + ((i * 3) % 4) * 0.07); const x = Math.cos(q) * w * 0.72, y = Math.sin(q) * h * 0.56; cloud.moveTo(x + r, y); cloud.arc(x, y, r, 0, 7); }
      g.fill(cloud);
    }, a);
  } },
  bubble_note: { intro: 600, build(k) {
    const a = k.text(0, { size: 6.4, font: 'font_longcang', in: 'typewriter', at: 350, ms: 700, color: '#4a3b12', maxWidth: 30, rotation: -4 });
    const s0 = Math.max(26, a.w + 8, a.h + 12);
    k.shape(-s0 / 2 - 2, -s0 / 2 - 3, s0 + 4, s0 + 5, { ms: 420 }, (g, { t, p }) => {
      const q = span(t, 0, 380), s = 1.35 - 0.35 * ease('easeOut', q); g.globalAlpha = Math.min(1, p * 2); around(g, 0, 0, s, -4 - (1 - q) * 10); const x = -s0 / 2, c = 5;
      g.shadowColor = '#00000070'; shade(g, 18, 7, 3);
      g.beginPath(); g.moveTo(x, x); g.lineTo(-x, x); g.lineTo(-x, -x - c); g.quadraticCurveTo(-x - c * 0.4, -x - c * 0.35, -x - c, -x); g.lineTo(x, -x); g.closePath();
      const l = g.createLinearGradient(0, x, 0, -x); l.addColorStop(0, '#ffe777'); l.addColorStop(1, '#ffd84a'); g.fillStyle = l; g.fill(); g.shadowColor = 'transparent';
      g.beginPath(); g.moveTo(-x, -x - c); g.quadraticCurveTo(-x - c * 0.8, -x - c * 0.9, -x - c, -x); g.quadraticCurveTo(-x - c * 0.4, -x - c * 0.35, -x, -x - c); g.fillStyle = '#e0b52c'; g.fill();
      g.save(); g.translate(0, x); g.rotate(0.05); fillRound(g, -5, -1.6, 10, 3.2, 0.2, '#ffffff99'); g.restore();
    }, a);
  } },
  bubble_chat: { intro: 1500, build(k) {
    const a = k.text(0, { size: 4.6, in: 'fade_in', at: 220, ms: 200, color: '#15171c', maxWidth: 44, style: { align: 'left', lineHeight: 1.35 } });
    const b = k.text(1, { size: 4.6, in: 'fade_in', at: 1250, ms: 200, color: '#0c2410', maxWidth: 44, style: { align: 'left', lineHeight: 1.35 } });
    const av = 8.4, total = Math.max(a.w, b.w) + av * 2 + 16, L = -total / 2, R = total / 2, ha = Math.max(a.h + 3.4, av), hb = Math.max(b.h + 3.4, av);
    left(a, L + av + 5, 0); a.y = 0; b.x = R - av - 5 - b.w / 2; b.y = ha / 2 + 3 + hb / 2;
    const row = (g: Canvas2D, n: TextNode, h: number, me: boolean, colors: [string, string], fill: string, p: number, t: number, at: number) => {
      const s = back((t - at) / 320) * Math.min(1, p * 2); if (t < at) return; const ax = me ? R - av : L, y = n.y, bx = me ? n.x - n.w / 2 - 2.6 : L + av + 2.4, bw = n.w + 5.2;
      around(g, me ? R : L, y + h / 2, Math.max(0, s));
      fillRound(g, ax, y - h / 2, av, av, 1.6, hGradient(g, ax, ax + av, ...colors)); g.fillStyle = '#ffffffee'; g.beginPath(); g.arc(ax + av / 2, y - h / 2 + av * 0.4, av * 0.18, 0, 7); g.fill(); g.beginPath(); g.ellipse(ax + av / 2, y - h / 2 + av * 0.85, av * 0.32, av * 0.24, 0, Math.PI, 0); g.fill();
      g.shadowColor = '#00000033'; shade(g, 8); const x = me ? bx + bw : bx, d = me ? 1 : -1, ty = y - h / 2 + av / 2; g.beginPath(); g.roundRect(bx, y - h / 2, bw, h, 1.6); g.moveTo(x, ty - 1.3); g.lineTo(x + d * 1.5, ty); g.lineTo(x, ty + 1.3); g.closePath(); g.fillStyle = fill; g.fill();
    };
    k.shape(L, -ha / 2, av + a.w + 8, ha, { ms: 320 }, (g, { t, p }) => row(g, a, ha, false, ['#6fb1ff', '#4a6cff'], '#ffffff', p, t, 0), a);
    k.shape(R - av - b.w - 8, b.y - hb / 2, av + b.w + 8, hb, { at: 1050, ms: 320 }, (g, { t, p }) => row(g, b, hb, true, ['#ffb36b', '#ff6b8f'], '#a5ee7a', p, t, 1050), a);
  } },
  bubble_ribbon: { intro: 800, build(k) {
    const a = k.text(0, { size: 7.4, font: 'font_huangyou', in: 'open_in', at: 250, ms: 500, color: '#fff6da', style: { letterSpacing: 0.08, shadow: { color: '#5e0010', opacity: 0.7, blur: 0.1, distance: 0.05, angle: 90 } } });
    const w = a.w / 2 + 6, h = a.h / 2 + 1.6, tail = 9, drop = 2.8;
    k.shape(-w - tail, -h, (w + tail) * 2, h * 2 + drop, { ms: 650 }, (g, { p }) => {
      for (const d of [-1, 1]) {
        const q = Math.max(0, p * 1.6 - 0.6), x = d * w * Math.min(1, p * 1.25), e = x + d * tail * q; if (q <= 0) continue;
        g.beginPath(); g.moveTo(x - d * 4, -h + drop); g.lineTo(e, -h + drop); g.lineTo(e - d * 3.4, drop); g.lineTo(e, h + drop); g.lineTo(x - d * 4, h + drop); g.closePath(); g.fillStyle = '#b3122a'; g.fill();
        g.beginPath(); g.moveTo(x, h); g.lineTo(x - d * 4, h + drop); g.lineTo(x - d * 4, h); g.closePath(); g.fillStyle = '#6e0716'; g.fill();
      }
      const ww = w * Math.min(1, p * 1.25), l = g.createLinearGradient(0, -h, 0, h); l.addColorStop(0, '#f0354f'); l.addColorStop(0.5, '#e01f3d'); l.addColorStop(1, '#c9152f'); g.fillStyle = l; g.fillRect(-ww, -h, ww * 2, h * 2);
      line(g, -ww, -h + 0.9, ww, -h + 0.9, '#ffd98a', 0.25); line(g, -ww, h - 0.9, ww, h - 0.9, '#ffd98a', 0.25);
    }, a);
  } },
  bubble_label: { intro: 900, build(k) {
    const a = k.text(0, { size: 5.4, in: 'fade_in', at: 560, ms: 350, style: { bold: true } }), w = a.w + 7, h = a.h + 2.6, x0 = 14, y0 = -7;
    left(a, x0 + 3.5, y0);
    k.shape(-3, y0 - h / 2, x0 + w + 3, h / 2 - y0 + 3, { ms: 850, easing: 'linear' }, (g, { t, p }) => {
      const out = Math.min(1, p * 3), pulse = (t % 1500) / 1500; g.globalAlpha = out;
      g.save(); g.globalAlpha = (1 - pulse) * out * 0.8; g.beginPath(); g.arc(0, 0, 0.9 + pulse * 3, 0, 7); g.strokeStyle = '#ffffff'; g.lineWidth = 0.35; g.stroke(); g.restore();
      const s = back(t / 250); g.beginPath(); g.arc(0, 0, 1.1 * s, 0, 7); g.fillStyle = '#ffffff'; g.shadowColor = '#00000088'; shade(g, 8); g.fill();
      const q1 = ease('easeOut', span(t, 150, 220)), q2 = ease('easeOut', span(t, 340, 160)); g.beginPath(); g.moveTo(0, 0); g.lineTo(7 * q1, y0 * q1); if (q2 > 0) g.lineTo(7 + (x0 - 7) * q2, y0); g.strokeStyle = '#ffffff'; g.lineWidth = 0.35; g.stroke();
      const q3 = ease('easeOut', span(t, 460, 380)); if (q3 > 0) { fillRound(g, x0, y0 - h / 2, w * q3, h, h / 2, '#12151ccc'); g.beginPath(); g.roundRect(x0, y0 - h / 2, w * q3, h, Math.min(h, w * q3) / 2); g.strokeStyle = '#ffffff66'; g.lineWidth = 0.2; g.stroke(); }
    }, a);
  } },
};
export type { Kit };
