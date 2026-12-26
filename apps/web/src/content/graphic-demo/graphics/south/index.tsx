import type { CSSProperties } from 'react';
import { AbsoluteFill } from 'remotion';
import { clamp, ease, font, lerp, retime, useClock, useFit, useStage, type Rect, type Word } from '@opencut/kit';

const HEAVY = font('noto-sans-sc'), SMALL = font('noto-serif-sc');

interface Props {
  lead: string; words: Word[];
  /** 第一个字的时刻，整句随它平移 */
  sayAtMs: number;
  accent: string; ink: string;
  /** 上下位置，在自动选好的位置上再挪多少（画布高的倍数） */
  y: number; size: number; dots: number;
  /** 每个字比前一个低多少（字号的倍数），0 为一条直线 */
  step: number;
  /** 人脸等不能挡住的地方，画布像素。直接填 graphic_context 的 faces.boxes */
  avoid?: Rect[];
}

/** 网点：半径随 fill 变大，约 0.72 时连成一片。间距太密压缩后会糊 */
const halftone = (pitch: number, fill: number): CSSProperties => {
  const r = fill * pitch, image = `radial-gradient(circle, #000 ${Math.max(0, r - 0.8)}px, transparent ${r + 0.8}px)`;
  return fill >= 0.74 ? {} : { maskImage: `${image},${image}`, WebkitMaskImage: `${image},${image}`, maskSize: `${pitch}px ${pitch}px`, WebkitMaskSize: `${pitch}px ${pitch}px`, maskPosition: `0 0, ${pitch / 2}px ${pitch / 2}px`, WebkitMaskPosition: `0 0, ${pitch / 2}px ${pitch / 2}px` };
};

/**
 * 套色印刷：说到哪个字，哪个字就由网点「印」出来，彩色一版先到，墨色一版随后套准，永远差那么一点。
 * words 用逐词时间；lead 是前面半句，小字，给大字让出落差。
 */
export default function KeywordPrint({ lead, words: spoken, sayAtMs, accent, ink, y, size, dots, step, avoid = [] }: Props) {
  const c = useClock(), s = useStage(), { u, safe } = s, words = retime(spoken, sayAtMs);
  // 字多时可以折成两行，尽量等长；英文词之间补上空格
  const wide = (t: string) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) < 256 ? 0.55 : 1), 0), total = words.reduce((n, w) => n + wide(w.text), 0);
  const arrange = (most: number): Word[][] => {
    const rows: Word[][] = [[]];
    let count = 0;
    for (const w of words) {
      if (rows.length < most && count && count + wide(w.text) / 2 >= total / 2) rows.push([]);
      const row = rows.at(-1)!, before = row.at(-1)?.text ?? '';
      row.push(/[A-Za-z0-9,.!?]$/.test(before) && /^[A-Za-z0-9]/.test(w.text) ? { ...w, text: ` ${w.text}` } : w); count += wide(w.text);
    }
    return rows;
  };
  // 横屏放中间；竖屏的人脸多在上半部，放到它下面。给了 avoid 就只用它上面或下面空着的那一块
  const end = safe.y + safe.h, faceTop = Math.min(s.h, ...avoid.map((a) => a.y)) - u * 4, faceEnd = Math.max(0, ...avoid.map((a) => a.y + a.h)) + u * 4, below = end - faceEnd >= faceTop - safe.y;
  const zone = !avoid.length ? { from: s.portrait ? s.h * 0.36 : 0, to: s.portrait ? end : s.h } : below ? { from: faceEnd, to: end } : { from: safe.y, to: faceTop }, lift = (lead ? 0.38 : 0) + Math.abs(step) * words.length;
  const one = arrange(1), two = arrange(total > (s.portrait ? 4 : 8) ? 2 : 1), across = { family: HEAVY, weight: 900, width: safe.w * 0.96, max: u * size, spacing: 0.01 }, text = (rows: Word[][]) => rows.map((r) => r.map((w) => w.text).join(''));
  const fitted = (rows: Word[][], fit: number) => ({ rows, size: Math.min(fit, Math.max(u * 9, (zone.to - zone.from) / (rows.length * 1.12 + lift))) }), single = fitted(one, useFit(text(one), across)), double = fitted(two, useFit(text(two), across));
  // 哪种排法字更大就用哪种
  const { rows, size: font_ } = double.size > single.size * 1.05 ? double : single;
  const leadSize = Math.max(u * 5, font_ * 0.26), tall = font_ * (rows.length * 1.12 + lift), middle = clamp(s.portrait || avoid.length ? (zone.from + zone.to) / 2 : s.h / 2, tall / 2, s.h - tall / 2);
  const pitch = Math.max(9, font_ * 0.05), offset = font_ * 0.055, first = words[0]?.ms ?? 0;
  const glyph: CSSProperties = { fontFamily: HEAVY, fontWeight: 900, fontSize: font_, lineHeight: 1.12, letterSpacing: '0.01em', whiteSpace: 'pre' };
  let index = 0;

  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', translate: `0 ${middle - s.h / 2 + y * s.h}px`, textAlign: 'left' }}>
      <div style={{ position: 'relative' }}>
        {lead && <div style={{ fontFamily: SMALL, fontWeight: 700, fontSize: leadSize, color: ink, letterSpacing: '0.08em', marginBottom: font_ * 0.02, paddingLeft: font_ * 0.05, translate: `0 ${(-(words.length - 1) / 2) * step * font_}px`, textShadow: `0 0 ${u}px rgba(0,0,0,.45), 0 ${u * 0.15}px ${u * 0.3}px rgba(0,0,0,.4)`, clipPath: `inset(-20% ${(1 - c.at(first - 620, 520, ease.wipe)) * 100}% -20% ${c.exit(300, 120) * 100}%)` }}>{lead}</div>}
        {rows.map((row, r) => (
          <div key={r} style={{ display: 'flex' }}>
            {row.map((w, i) => {
              const k = index++, back = c.at(w.ms - 170, 420, ease.out), front = c.at(w.ms - 20, 260, ease.out), out = c.exit(300, 140 - k * (140 / words.length), ease.in);
              if (back <= 0) return <span key={i} style={{ ...glyph, visibility: 'hidden' }}>{w.text}</span>;
              const slip = lerp(font_ * 0.16, offset, front);
              return (
                <span key={i} style={{ ...glyph, position: 'relative', top: (k - (words.length - 1) / 2) * step * font_ }}>
                  {/* 压在实拍上时，先垫一层同形的暗影，两版颜色才干净 */}
                  <span style={{ position: 'absolute', left: slip * 0.5, top: slip * 0.5, color: 'transparent', textShadow: `0 0 ${font_ * 0.12}px rgba(0,0,0,${0.5 * front * (1 - out)})` }}>{w.text}</span>
                  <span style={{ position: 'absolute', left: slip, top: slip, color: accent, ...halftone(pitch, lerp(0, dots, back) * (1 - out)) }}>{w.text}</span>
                  <span style={{ position: 'relative', color: ink, ...halftone(pitch, clamp(front - out) * 0.75), opacity: clamp(front * 4) }}>{w.text}</span>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
}
