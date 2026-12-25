import { AbsoluteFill } from 'remotion';
import { Canvas, Draw, Shade, bands, clamp, digitsOf, ease, edge, font, formatNumber, lerp, mix, useClock, useFit, useStage } from '@opencut/kit';

const TEXT = font('noto-sans-sc'), NUM = font('oswald');

interface Props {
  title: string; rows: { label: string; value: number }[]; unit: string; source: string;
  /** 上方大数字：几倍、百分比，或不显示 */
  gain: 'times' | 'percent' | 'none'; gainLabel: string;
  showAtMs: number; growAtMs: number; growMs: number;
  accent: string; ink: string; shade: number; side: 'left' | 'center' | 'right';
}

/**
 * 倍数柱：最后一根由「第一根那么高」的方块一块块摞起来，涨了几倍是数得出来的。
 * growAtMs 对准口播里说出涨幅的那个字，growMs 盖住这几个字。
 */
export default function DataBars({ title, rows, unit, source, gain, gainLabel, showAtMs, growAtMs, growMs, accent, ink, shade, side }: Props) {
  const c = useClock(), s = useStage(), { u, safe } = s, n = Math.max(1, rows.length);
  const w = s.portrait ? safe.w : Math.min(safe.w * 0.56, u * (34 + n * 15)), x = side === 'left' ? safe.x : side === 'right' ? safe.x + safe.w - w : safe.x + (safe.w - w) / 2;
  const values = rows.map((r) => Math.max(0, Number(r.value) || 0)), max = Math.max(...values, 1e-9), band = bands(n, w, 0.34), numSize = u * 7.4 * Math.min(1, band.w / u / 14);
  // 柱高：给标题、数值留位置；涨幅的大数字放在前几根柱子上方的空处，空处不够就把柱子压低一些
  const base = safe.y + safe.h - u * 9.5, room = Math.min(base - safe.y, u * 104), showGain = gain !== 'none' && n > 1, second = n > 1 ? Math.max(...values.slice(0, -1)) / max : 0;
  const bigSize = Math.min(u * (s.portrait ? 23 : 18), Math.max(band.x(n - 1) - u * 3, w * 0.4) / 2.15), tall = Math.min(room - u * 7 - numSize * 1.5, showGain ? (room - bigSize * 1.12 - u * 22) / Math.max(second, 0.01) : Infinity), top = base - room;
  const first = values[0]!, last = values[n - 1]!, digits = Math.max(...rows.map((r) => digitsOf(r.value))), H = (v: number) => (v / max) * tall;
  const out = c.exit(360, 200), leave = (i: number) => c.exit(360, 200 - i * (200 / n));

  // 摞方块：每块依次冲上去，块与块之间略微重叠，像一口气顶上去
  const ratio = first > 0 ? last / first : 0, stacked = ratio >= 1.8 && ratio <= 14, blocks = stacked ? Math.ceil(ratio - 0.02) : 1, step = growMs / (blocks + 0.6);
  const parts = Array.from({ length: blocks }, (_, k) => ({ size: stacked ? Math.min(1, ratio - k) * first : last, p: c.at(growAtMs + k * step, stacked ? step * 1.6 : growMs) }));
  const grown = parts.reduce((v, b) => v + b.size * b.p, 0), done = clamp(grown / (last || 1)), dim = c.at(growAtMs, 400);
  const cut = u * 0.5, change = first > 0 ? (last >= first ? Math.max(0, grown / first - 1) : grown / first - 1) : 0, big = gain === 'times' ? change.toFixed(1) : `${change >= 0 ? '+' : '−'}${Math.abs(change * 100).toFixed(0)}`;
  const titleSize = useFit(title, { family: TEXT, weight: 700, width: w, max: u * 4.8 });
  const text = { position: 'absolute' as const, whiteSpace: 'nowrap' as const, color: ink };

  return (
    <AbsoluteFill style={{ fontFamily: TEXT }}>
      {shade > 0 && <div style={{ opacity: c.at(showAtMs, 500) * (1 - out) }}><Shade rect={{ x, y: top, w, h: base - top + u * 8 }} from={s.portrait || side === 'center' ? 'band' : side} strength={shade} spread={0.45} /></div>}
      <Canvas w={s.w} h={s.h}>
        {rows.map((r, i) => {
          const bx = x + band.x(i), gone = 1 - leave(i);
          if (i < n - 1) { const h = H(values[i]!) * c.at(showAtMs + 180 + i * 110, 620) * gone; return <rect key={i} x={bx} y={base - h} width={band.w} height={h} fill={mix(ink, '#7d828c', dim * 0.55)} />; }
          let y = base;
          return <g key={i}>{parts.map((b, k) => { const h = H(b.size) * b.p * gone; y -= h; return h > 0.5 && <rect key={k} x={bx} y={y} width={band.w} height={Math.max(0, h - (k < blocks - 1 ? cut * gone : 0))} fill={accent} />; })}</g>;
        })}
        <Draw d={`M${x - u * 2} ${base}H${x + w + u * 2}`} to={c.at(showAtMs, 700)} from={out} stroke={ink} strokeWidth={s.hair * 1.6} />
      </Canvas>

      <div style={{ ...text, left: x, top, fontSize: titleSize, fontWeight: 700, letterSpacing: '0.02em', textShadow: edge(titleSize), clipPath: `inset(-20% ${(1 - c.at(showAtMs + 60, 700, ease.wipe)) * 100}% -20% ${out * 100}%)` }}>{title}</div>
      {rows.map((r, i) => {
        const focus = i === n - 1, p = c.at(showAtMs + 120 + i * 110, 500), gone = leave(i), rise = focus ? H(grown) : H(values[i]!) * c.at(showAtMs + 180 + i * 110, 620), size = numSize * (focus ? 1 : 0.76);
        return (
          <div key={i}>
            <div style={{ ...text, left: x + band.x(i), width: band.w, top: base + u * 1.5, textAlign: 'center', fontSize: u * 3.6, fontWeight: focus ? 700 : 500, color: focus ? accent : ink, textShadow: edge(u * 3.6), opacity: p * (1 - gone), translate: `0 ${(1 - p) * u * 2}px` }}>{r.label}</div>
            <div style={{ ...text, left: x + band.x(i) - band.w / 2, width: band.w * 2, top: base - rise * (1 - gone) - size * 1.42, textAlign: 'center', fontFamily: NUM, fontWeight: 600, fontSize: size, lineHeight: 1.3, fontVariantNumeric: 'tabular-nums', textShadow: edge(size), color: focus ? accent : ink, opacity: (focus ? clamp(done * 8) : p) * (1 - gone) * (focus ? 1 : lerp(1, 0.7, dim)) }}>
              {formatNumber(focus ? grown : values[i]! * c.at(showAtMs + 180 + i * 110, 620), { digits })}{unit && <span style={{ fontFamily: TEXT, fontSize: '0.5em', marginLeft: '0.15em' }}>{unit}</span>}
            </div>
          </div>
        );
      })}
      {showGain && (
        <div style={{ ...text, left: x, top: top + titleSize * 2.1, opacity: clamp(dim * 3) * (1 - out) }}>
          {gainLabel && <div style={{ fontSize: u * 3.8, fontWeight: 500, textShadow: edge(u * 3.8), clipPath: `inset(-20% ${(1 - c.at(growAtMs - 200, 400, ease.wipe)) * 100}% -20% 0)` }}>{gainLabel}</div>}
          <div style={{ color: accent, fontFamily: NUM, fontWeight: 700, fontSize: bigSize, opacity: clamp(Math.abs(change) * 6), lineHeight: 1.12, letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums', textShadow: edge(bigSize, '0,0,0', 0.35), translate: `0 ${(1 - c.at(growAtMs, 420)) * bigSize * 0.3 + out * bigSize * 0.3}px` }}>
            {big}<span style={{ fontFamily: TEXT, fontWeight: 900, fontSize: '0.34em', marginLeft: '0.14em' }}>{gain === 'times' ? '倍' : '%'}</span>
          </div>
        </div>
      )}
      {source && <div style={{ ...text, left: x, top: base + u * 7.4, fontSize: u * 2.5, opacity: 0.72 * c.at(showAtMs + 500, 600) * (1 - out), textShadow: edge(u * 2.5) }}>{source}</div>}
    </AbsoluteFill>
  );
}
