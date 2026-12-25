import type { CSSProperties } from 'react';
import { AbsoluteFill } from 'remotion';
import { clamp, ease, font, lerp, retime, useClock, useFit, useStage, type Word } from '@opencut/kit';

const HEAVY = font('noto-sans-sc'), SMALL = font('noto-serif-sc');

interface Props {
  lead: string; words: Word[];
  /** 第一个字的时刻，整句随它平移 */
  sayAtMs: number;
  accent: string; ink: string; y: number; size: number; dots: number;
  /** 每个字比前一个低多少（字号的倍数），0 为一条直线 */
  step: number;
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
export default function KeywordPrint({ lead, words: spoken, sayAtMs, accent, ink, y, size, dots, step }: Props) {
  const c = useClock(), s = useStage(), { u, safe } = s, words = retime(spoken, sayAtMs);
  // 竖屏字多时折成两行，尽量等长
  const total = words.reduce((n, w) => n + [...w.text].length, 0), rows: Word[][] = [[]];
  let count = 0; for (const w of words) { if (s.portrait && total > 4 && count >= total / 2 && rows.length < 2) rows.push([]); rows.at(-1)!.push(w); count += [...w.text].length; }
  const font_ = useFit(rows.map((r) => r.map((w) => w.text).join('')), { family: HEAVY, weight: 900, width: safe.w * 0.96, max: u * size, spacing: 0.01 });
  const pitch = Math.max(9, font_ * 0.05), offset = font_ * 0.055, first = words[0]?.ms ?? 0;
  const glyph: CSSProperties = { fontFamily: HEAVY, fontWeight: 900, fontSize: font_, lineHeight: 1.12, letterSpacing: '0.01em', whiteSpace: 'pre' };
  let index = 0;

  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', translate: `0 ${y * s.h}px`, textAlign: 'left' }}>
      <div style={{ position: 'relative' }}>
        {lead && <div style={{ fontFamily: SMALL, fontWeight: 700, fontSize: Math.max(u * 5, font_ * 0.26), color: ink, letterSpacing: '0.08em', marginBottom: font_ * 0.02, paddingLeft: font_ * 0.05, translate: `0 ${(-(total - 1) / 2) * step * font_}px`, textShadow: `0 0 ${u}px rgba(0,0,0,.45), 0 ${u * 0.15}px ${u * 0.3}px rgba(0,0,0,.4)`, clipPath: `inset(-20% ${(1 - c.at(first - 620, 520, ease.wipe)) * 100}% -20% ${c.exit(300, 120) * 100}%)` }}>{lead}</div>}
        {rows.map((row, r) => (
          <div key={r} style={{ display: 'flex' }}>
            {row.map((w, i) => {
              const k = index++, back = c.at(w.ms - 170, 420, ease.out), front = c.at(w.ms - 20, 260, ease.out), out = c.exit(300, 140 - k * (140 / words.length), ease.in);
              if (back <= 0) return <span key={i} style={{ ...glyph, visibility: 'hidden' }}>{w.text}</span>;
              const slip = lerp(font_ * 0.16, offset, front);
              return (
                <span key={i} style={{ ...glyph, position: 'relative', top: (k - (total - 1) / 2) * step * font_ }}>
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
