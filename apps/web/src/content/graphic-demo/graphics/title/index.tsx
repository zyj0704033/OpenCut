import type { CSSProperties } from 'react';
import { AbsoluteFill } from 'remotion';
import { Canvas, Draw, Shade, ease, edge, font, mix, rand, useClock, useLines, useStage } from '@opencut/kit';

const TITLE = font('noto-serif-sc'), LATIN = font('playfair-display');

interface Props { title: string; sub: string; mark: string; showAtMs: number; accent: string; ink: string; shade: number; align: 'left' | 'center' }

/**
 * 光帘标题：字被切成竖直的细条，像一道道光落下来，收拢成字；离开时再向上抽走。
 * 横屏一行或两行；竖屏改为竖排，气势更足。标题按回车分行，太长时自己折行。
 */
export default function TitleCurtain({ title, sub, mark, showAtMs, accent, ink, shade, align }: Props) {
  const c = useClock(), s = useStage(), { u, safe } = s, upright = s.portrait;
  const room = upright ? s.h * 0.52 : safe.w * (align === 'left' ? 0.8 : 0.94);
  const { lines, size, width: long } = useLines(title, { family: TITLE, weight: 900, width: room, height: upright ? safe.w * 0.62 : s.h * 0.46, max: u * (upright ? 19 : title.includes('\n') || title.includes('/') ? 17 : 20), min: u * 10, spacing: 0.06, maxLines: 3 });
  const subs = useLines(sub, { family: TITLE, weight: 600, width: upright ? s.h * 0.56 : align === 'left' ? safe.w * 0.8 : safe.w - u * 12, max: u * 3.7, min: u * 3.2, spacing: 0.14, lineHeight: 1.5 }), subSize = subs.size;
  // 宽度按量出来的算，英文、数字比汉字窄得多
  const thick = size * 1.22 * lines.length, w = upright ? thick : long, h = upright ? long : thick, below = u * 3 + subSize * 1.5 * (sub || mark ? subs.lines.length || 1 : 0);
  const x = upright ? safe.x + safe.w - w : align === 'left' ? safe.x : (s.w - w) / 2, y = upright ? s.h * 0.15 : align === 'left' ? safe.y + safe.h - h - Math.max(u * 12, below) : s.h / 2 - h / 2 - u * 3;
  const block: CSSProperties = { position: 'absolute', inset: 0, fontFamily: TITLE, fontWeight: 900, fontSize: size, lineHeight: 1.22, letterSpacing: '0.06em', whiteSpace: 'pre', textAlign: align === 'center' && !upright ? 'center' : 'left', ...(upright ? { writingMode: 'vertical-rl' } : {}) };
  const strips = Math.round((upright ? 26 : 56 / lines.length ** 0.5) * (upright ? lines.length : 1)), settled = c.at(showAtMs + 1500, 500), out = c.exit(620, 0), content = lines.join('\n');
  const under = upright ? { x: x - u * 3 - subSize * 1.5 * Math.max(1, subs.lines.length), y: y + size * 0.12 } : { x: align === 'left' ? x + size * 0.05 : s.w / 2, y: y + h + u * 3 }, line = upright ? `M${x - u * 1.6} ${y + size * 0.12}V${y + h - size * 0.06}` : `M${x + size * 0.05} ${y + h + u * 0.8}H${x + w - size * 0.06}`;

  return (
    <AbsoluteFill>
      {shade > 0 && <div style={{ opacity: c.at(showAtMs, 900) * (1 - out) }}><Shade rect={{ x, y, w, h: h + u * 8 }} from={upright ? 'right' : align === 'left' ? 'bottom' : 'band'} strength={shade * (upright ? 0.8 : 1)} spread={upright ? 2.2 : 0.8} /></div>}
      <div style={{ position: 'absolute', left: x, top: y, width: w, height: h }}>
        {/* 收拢之后换成整块文字，细条之间不会留缝 */}
        {settled > 0 && out <= 0 && <div style={{ ...block, color: ink, textShadow: edge(size, '0,0,0', 0.45 * settled) }}>{content}</div>}
        {(settled < 1 || out > 0) && Array.from({ length: strips }, (_, i) => {
          const k = i / (strips - 1), late = (k * 0.55 + (Math.sin(k * 11 + 1) * 0.5 + 0.5) * 0.3 + rand(i + 3) * 0.15) * 760, p = c.at(showAtMs + late, 820), q = c.exit(420, 200 - (Math.sin(k * 9) * 0.5 + 0.5) * 140 - rand(i + 40) * 60), stretch = 1 + (1 - p) ** 2 * 5 + q * 4;
          return p > 0 && q < 1 && (
            <div key={i} style={{ position: 'absolute', inset: 0, clipPath: `inset(-600% ${100 - ((i + 1.04) / strips) * 100}% -600% ${(i / strips) * 100}%)` }}>
              <div style={{ position: 'absolute', inset: 0, transformOrigin: '50% 100%', transform: `translateY(${(-(1 - p) * 0.35 - q * 0.5) * size}px) scaleY(${stretch})`, opacity: Math.min(1, p * 1.6) * (1 - q) }}>
                <div style={{ ...block, color: mix(accent, ink, Math.min(p ** 3, 1 - q)) }}>{content}</div>
              </div>
            </div>
          );
        })}
      </div>
      <Canvas w={s.w} h={s.h}><Draw d={line} to={c.at(showAtMs + 700, 1100, ease.inOut)} from={c.exit(500, 100)} stroke={accent} strokeWidth={s.hair * 1.4} /></Canvas>
      {(sub || mark) && (
        <div style={{ position: 'absolute', left: under.x, top: under.y, display: 'flex', alignItems: 'baseline', gap: '0.9em', whiteSpace: 'pre', color: ink, fontFamily: TITLE, fontWeight: 600, fontSize: subSize, lineHeight: 1.5, letterSpacing: '0.14em', textAlign: align === 'center' && !upright ? 'center' : 'left', textShadow: edge(subSize), translate: upright || align === 'left' ? undefined : '-50% 0', opacity: c.at(showAtMs + 1150, 700) * (1 - c.exit(300, 260)), ...(upright ? { writingMode: 'vertical-rl' } : {}) }}>
          {mark && <span style={{ fontFamily: LATIN, fontStyle: 'normal', fontWeight: 700, letterSpacing: '0.04em', textCombineUpright: 'all' }}>{mark}</span>}<span>{subs.lines.join('\n')}</span>
        </div>
      )}
    </AbsoluteFill>
  );
}
