import type { CSSProperties } from 'react';
import { AbsoluteFill } from 'remotion';
import { clamp, ease, edge, font, lerp, measure, mix, smoothTrack, trackAt, useClock, useGlyphs, useStage, type TrackPoint } from '@opencut/kit';

const HEAVY = font('noto-sans-sc'), RING = font('smiley-sans');

interface Props {
  /** 目标的中心与大小，0..1，左上角为原点。graphic_context 给出的轨迹可直接填 */
  track: TrackPoint[];
  word: string; text: string; showAtMs: number; wordAtMs: number;
  radius: number; tilt: number; roll: number; /** 每秒转多少度 */ turn: number;
  /** 遮挡用的椭圆是目标外框的几倍。物体不圆时调到刚好压住它的边 */
  outline: number;
  accent: string; ink: string;
}

/**
 * 环绕的字：一句话串成一圈绕着画面里的东西转，前半圈从它面前过，后半圈被它挡住；大字从它身后升起来。
 * 遮挡靠目标的轨迹挖出一个椭圆：背后那一层在椭圆里透明，看上去就像真的在它后面。
 */
export default function OrbitWords({ track, word, text, showAtMs, wordAtMs, radius, tilt, roll, turn, outline, accent, ink }: Props) {
  const c = useClock(), s = useStage(), { u } = s, path = smoothTrack(track), here = trackAt(path, c.ms, s), R = (Math.max(here.w, here.h) / 2) * radius, out = c.exit(420);
  useGlyphs(text, RING, 400); useGlyphs(word || ' ', HEAVY, 900);

  // ---------- 字环：字数不够一圈就重复，正好首尾相接 ----------
  const size = Math.max(u * 4.6, R * 0.3), phrase = `${text.trim()} · `, one = Math.max(1, measure(phrase, { family: RING, size, spacing: 0.06 })), around = 2 * Math.PI * R, times = Math.max(1, Math.round(around / one)), chars = [...phrase.repeat(times)];
  const widths = chars.map((ch) => measure(ch, { family: RING, size, spacing: 0.06 })), full = widths.reduce((a, b) => a + b, 0), swept = c.at(showAtMs, 1300, ease.inOut), spin = ((c.ms - showAtMs) / 1000) * turn - (1 - swept) * 70;
  let walked = 0;
  const ring = chars.map((ch, i) => { const mid = walked + widths[i]! / 2; walked += widths[i]!; const share = mid / full, angle = share * 360 - spin; return { ch, share, angle, front: Math.cos((angle * Math.PI) / 180) }; });
  const space: CSSProperties = { position: 'absolute', left: here.x, top: here.y, width: 0, height: 0, transformStyle: 'preserve-3d', transform: `rotateZ(${roll + c.drift(1, 7000) * 1.2}deg) rotateX(${-tilt}deg) scale(${1 + out * 0.35})` };
  const glyphs = (front: boolean) => (
    <AbsoluteFill style={{ perspective: R * 5, perspectiveOrigin: `${here.x}px ${here.y}px`, opacity: 1 - out }}>
      <div style={space}>
        {ring.map(({ ch, share, angle, front: z }, i) => {
          const p = clamp((swept * 1.25 - share) * 5); if (z > 0 !== front || p <= 0) return null;
          return <span key={i} style={{ position: 'absolute', left: 0, top: 0, translate: '-50% -50%', whiteSpace: 'pre', fontFamily: RING, fontSize: size, lineHeight: 1, transform: `rotateY(${angle}deg) translateZ(${R}px)`, color: mix(mix(accent, '#000000', 0.45), accent, front ? 0.55 + 0.45 * z : 0.4 * (1 + z)), opacity: p, textShadow: front ? edge(size, '0,0,0', 0.45) : undefined }}>{ch}</span>;
        })}
      </div>
    </AbsoluteFill>
  );

  // ---------- 身后：大字从目标背后升起来，露出上半截 ----------
  const wide = Math.max(0.01, measure(word || ' ', { family: HEAVY, weight: 900, size: 100 }) / 100), big = Math.min(u * 44, (s.w * 0.86) / wide, here.y - here.h * 0.18 + u * 4), rise = c.at(wordAtMs, 720), up = here.y - (here.h / 2) * outline * 0.72;
  const ex = (here.w / 2) * outline, ey = (here.h / 2) * outline, soft = 0.985, hole = `radial-gradient(ellipse ${ex}px ${ey}px at ${here.x}px ${here.y}px, transparent ${soft * 100}%, #000 101%)`;

  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ maskImage: hole, WebkitMaskImage: hole }}>
        {word && rise > 0 && <div style={{ position: 'absolute', left: clamp(here.x, (big * wide) / 2 + u * 3, s.w - (big * wide) / 2 - u * 3), top: up, translate: `-50% ${lerp(0, -86, rise) + out * 60}%`, opacity: clamp(rise * 3) * (1 - out), fontFamily: HEAVY, fontWeight: 900, fontSize: big, lineHeight: 1.1, whiteSpace: 'nowrap', color: ink, textShadow: edge(big, '0,0,0', 0.3) }}>{word}</div>}
        {glyphs(false)}
      </AbsoluteFill>
      {glyphs(true)}
    </AbsoluteFill>
  );
}
