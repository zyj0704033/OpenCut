import { AbsoluteFill } from 'remotion';
import { Canvas, Draw, Shade, bands, clamp, digitsOf, ease, edge, font, formatNumber, lerp, measure, mix, overlap, splitLines, useClock, useGlyphs, useLines, useStage, type Rect, type Stage } from '@opencut/kit';

const TEXT = font('noto-sans-sc'), NUM = font('oswald');

interface Props {
  title: string; rows: { label: string; value: number }[]; unit: string; source: string;
  /** 大数字：几倍、百分比，或不显示。跌了或涨得不到一倍时自动换成百分比 */
  gain: 'times' | 'percent' | 'none'; gainLabel: string;
  showAtMs: number; growAtMs: number; growMs: number;
  accent: string; ink: string; shade: number;
  side: 'auto' | 'left' | 'center' | 'right'; level: 'auto' | 'top' | 'bottom';
  /** 人脸等不能挡住的地方，画布像素。直接填 graphic_context 的 faces.boxes */
  avoid?: Rect[];
}

/** 图表占哪一块：横屏放一侧，竖屏放人脸以上或以下的空处，高不过画面的 45% */
function panel(s: Stage, count: number, side: Props['side'], level: Props['level'], avoid: readonly Rect[]): Rect & { side: 'left' | 'center' | 'right'; low: boolean } {
  const { safe, u } = s, hit = (r: Rect) => avoid.reduce((n, a) => n + overlap(r, a), 0);
  if (s.portrait) {
    const top = Math.min(...avoid.map((a) => a.y), s.h), bottom = Math.max(...avoid.map((a) => a.y + a.h), 0), end = safe.y + safe.h, over = top - u * 3 - safe.y, under = end - bottom - u * 3;
    const low = level === 'bottom' || (level !== 'top' && (!avoid.length || under >= over)), h = clamp(avoid.length ? (low ? under : over) : s.h * 0.42, s.h * 0.28, s.h * 0.45);
    return { x: safe.x, w: safe.w, y: low ? end - h : safe.y, h, side: 'center', low };
  }
  // 行数多时用上整个宽度，每根柱子才够宽
  const w = count > 7 ? safe.w : Math.min(safe.w * 0.56, u * (34 + Math.max(2, count) * 15)), at = (k: 'left' | 'center' | 'right'): Rect => ({ x: safe.x + (safe.w - w) * { left: 0, center: 0.5, right: 1 }[k], y: safe.y, w, h: safe.h });
  const pick = side !== 'auto' ? side : hit(at('right')) < hit(at('left')) ? 'right' : 'left';
  return { ...at(pick), side: pick, low: true };
}

/**
 * 倍数柱：最后一根由「第一根那么高」的方块一块块摞起来，涨了几倍是数得出来的。
 * growAtMs 对准口播里说出涨幅的那个字，growMs 盖住这几个字。
 */
export default function DataBars({ title, rows, unit, source, gain, gainLabel, showAtMs, growAtMs, growMs, accent, ink, shade, side, level, avoid = [] }: Props) {
  const c = useClock(), s = useStage(), { u } = s, n = rows.length, box = panel(s, n, side, level, avoid), { x, w } = box, bottom = box.y + box.h;
  const values = rows.map((r) => Number(r.value) || 0), first = values[0] ?? 0, last = values[n - 1] ?? 0, many = n > 7, band = bands(Math.max(1, n), w, many ? 0.25 : 0.34), pitch = n > 1 ? band.x(1) : w;

  useGlyphs('0123456789.,−+', NUM, 600);
  useGlyphs(rows.map((r) => r.label).join('') + unit || ' ', TEXT, 700);
  // ---------- 字：先量宽度再定字号，放不下就折行、少写几个，不挤成一串 ----------
  const digits = Math.max(0, ...rows.map((r) => digitsOf(r.value))), show = (v: number) => formatNumber(v, { digits }), wide = (t: string, family: string, weight: number) => measure(t, { family, weight, size: 100 }) / 100;
  const peak = values.indexOf(Math.max(...values)), marked = (i: number) => !many || i === 0 || i === n - 1 || (i === peak && i > 1 && i < n - 3);
  const room = pitch * (many ? 2.3 : 1.02), number = Math.max(0.01, ...values.filter((_, i) => marked(i)).map((v) => wide(show(v), NUM, 600))), short = [...unit].length <= 2, unitWide = short && unit ? wide(unit, TEXT, 500) * 0.5 + 0.15 : 0;
  const withUnit = short && room / (number + unitWide) >= u * 3.6, numSize = clamp(room / (number + (withUnit ? unitWide : 0)), u * 3, u * 7.4);
  // 单位太长、写不进柱子上方时，在标题后写一次
  const heading = [title, unit && !withUnit ? `（${unit}）` : ''].join(''), head = useLines(heading, { family: TEXT, weight: 700, width: w, max: u * 4.8, min: u * 3.8, spacing: 0.02, lineHeight: 1.3 });
  const labelWide = Math.max(0.01, ...rows.map((r) => wide(r.label, TEXT, 700))), cell = pitch * 0.94, folded = !many && cell / labelWide < u * 2.8, labels = rows.map((r) => (folded && [...r.label].length > 3 ? splitLines(r.label, 2, (t) => wide(t, TEXT, 700)) : [r.label]));
  const labelSize = clamp(cell / Math.max(0.01, ...labels.flat().map((t) => wide(t, TEXT, 700))), u * 2.6, u * 3.6), every = Math.max(1, Math.ceil((Math.max(0, ...labels.flat().map((t) => wide(t, TEXT, 700))) * labelSize) / cell - 0.02));
  const labelled = (i: number) => i === n - 1 || (i % every === 0 && n - 1 - i >= every), labelH = labelSize * 1.3 * Math.max(1, ...labels.map((l) => l.length)) + u * 1.6;

  // ---------- 涨幅 ----------
  const ratio = first > 0 ? last / first : 0, meaningful = gain !== 'none' && n > 1 && first > 0 && last >= 0, times = gain === 'times' && ratio >= 2, bigUnit = times ? '倍' : '%';
  // 柱子摞到哪儿，数字就数到哪儿
  const stacked = ratio >= 1.8 && ratio <= 14 && values.every((v) => v >= 0), blockCut = u * 0.5;

  // ---------- 高度：标题在上，涨幅放在矮柱子上方的空处，其余给柱子 ----------
  const top = box.y, headH = head.lines.length && heading ? head.size * 1.3 * head.lines.length : 0, floor = bottom - (source ? u * 3.8 : 0), rising = last >= first;
  const bigSize = meaningful ? Math.min(u * 18, box.h * 0.24, (w * (many ? 0.32 : 0.46)) / 2.15) : 0, gainLabelH = meaningful && gainLabel ? u * 5.2 : 0, gainTop = top + headH + u * 1.2, gainBottom = gainTop + gainLabelH + bigSize * 1.12;
  const max = Math.max(0, ...values), min = Math.min(0, ...values), above = numSize * 1.42, belowNeed = min < 0 ? numSize * 1.35 : 0;
  const zeroAt = (k: number) => floor - Math.max(labelH, -min * k + belowNeed), gainW = bigSize * 2.9, underGain = (i: number) => meaningful && (rising ? band.x(i) < gainW : band.x(i) + band.w > w - gainW);
  const fits = (k: number) => values.every((v, i) => zeroAt(k) - Math.max(0, v) * k - (marked(i) ? above * (i === n - 1 ? 1 : 0.8) : 0) >= (underGain(i) ? gainBottom : gainTop));
  let scale = 0; for (let lo = 0, hi = box.h / (max - min || 1), i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (fits(mid)) scale = lo = mid; else hi = mid; }
  const zero = zeroAt(scale), H = (v: number) => v * scale;

  // ---------- 动作 ----------
  const out = c.exit(360, 200), leave = (i: number) => c.exit(360, 200 - i * (200 / Math.max(1, n))), dim = c.at(growAtMs, 400);
  // 每块依次冲上去，略微重叠，像一口气顶上去。零头比缝还窄时不单独画
  const whole = Math.floor(ratio + 1e-6), rest = ratio - whole, blocks = !stacked ? 1 : whole + (rest * H(first) > blockCut * 2.4 ? 1 : 0), step = growMs / (blocks + 0.6);
  const parts = Array.from({ length: blocks }, (_, k) => ({ size: !stacked ? last : k < whole ? first : rest * first, p: c.at(growAtMs + k * step, stacked ? step * 1.6 : growMs) }));
  const done = c.at(growAtMs, growMs), grown = stacked ? Math.min(last, parts.reduce((v, b) => v + b.size * b.p, 0)) : last * done, shown = blocks > 0 && parts.at(-1)!.p >= 1 ? last : grown;
  const change = (stacked && times ? Math.max(0, shown / first - 1) : (ratio - 1) * done), big = times ? change.toFixed(1) : `${change > 0.005 ? '+' : change < -0.005 ? '−' : ''}${Math.abs(change * 100).toFixed(0)}`;
  const text = { position: 'absolute' as const, whiteSpace: 'pre' as const, color: ink }, rise = (i: number) => c.at(showAtMs + 180 + i * (many ? 45 : 110), 620);

  return (
    <AbsoluteFill style={{ fontFamily: TEXT }}>
      {shade > 0 && <div style={{ opacity: c.at(showAtMs, 500) * (1 - out) }}><Shade rect={{ ...box }} from={s.portrait ? (box.low ? 'bottom' : 'top') : box.side === 'center' || many ? 'band' : box.side} strength={shade} spread={0.45} /></div>}
      <Canvas w={s.w} h={s.h}>
        {rows.map((_, i) => {
          const bx = x + band.x(i), gone = 1 - leave(i), v = values[i]!;
          if (i < n - 1 || !stacked) { const h = H(v) * (i < n - 1 ? rise(i) : done) * gone; return <rect key={i} x={bx} y={zero - Math.max(0, h)} width={band.w} height={Math.abs(h)} fill={i < n - 1 ? mix(ink, '#7d828c', dim * 0.55) : accent} />; }
          let y = zero;
          // 缝留在每块的顶上，最底一块贴着基线
          return <g key={i}>{parts.map((b, k) => { const h = H(b.size) * b.p * gone, cut = k < blocks - 1 ? blockCut * Math.min(1, b.p * 2) * gone : 0; y -= h; return h > cut + 0.5 && <rect key={k} x={bx} y={y + cut} width={band.w} height={h - cut} fill={accent} />; })}</g>;
        })}
        <Draw d={`M${x - u * 2} ${zero}H${x + w + u * 2}`} to={c.at(showAtMs, 700)} from={out} stroke={ink} strokeWidth={s.hair * 1.6} />
      </Canvas>

      {heading && <div style={{ ...text, left: x, top, fontSize: head.size, lineHeight: 1.3, fontWeight: 700, letterSpacing: '0.02em', textShadow: edge(head.size), clipPath: `inset(-20% ${(1 - c.at(showAtMs + 60, 700, ease.wipe)) * 100}% -20% ${out * 100}%)` }}>{head.lines.join('\n')}</div>}
      {rows.map((r, i) => {
        const focus = i === n - 1, p = c.at(showAtMs + 120 + i * (many ? 45 : 110), 500), gone = leave(i), v = values[i]!, now = focus ? shown : v * rise(i), size = numSize * (focus ? 1 : 0.78), mid = x + band.x(i) + band.w / 2, tip = zero - H(now) * (1 - gone);
        return (
          <div key={i}>
            {labelled(i) && <div style={{ ...text, left: mid, translate: `-50% ${(1 - p) * u * 2 * (v < 0 ? -1 : 1)}px`, top: v < 0 ? zero - labelH + u * 0.4 : zero + u * 1.2, textAlign: 'center', fontSize: labelSize, lineHeight: 1.3, fontWeight: focus ? 700 : 500, color: focus ? accent : ink, textShadow: edge(labelSize), opacity: p * (1 - gone) }}>{labels[i]!.join('\n')}</div>}
            {marked(i) && <div style={{ ...text, left: mid, translate: '-50% 0', top: v < 0 ? tip + size * 0.1 : tip - size * 1.4, fontFamily: NUM, fontWeight: 600, fontSize: size, lineHeight: 1.3, fontVariantNumeric: 'tabular-nums', textShadow: edge(size), color: focus ? accent : ink, opacity: (focus ? c.at(growAtMs, 250) : p) * (1 - gone) * (focus ? 1 : lerp(1, 0.7, dim)) }}>
              {show(now).replace('-', '−')}{withUnit && unit && <span style={{ fontFamily: TEXT, fontSize: '0.5em', marginLeft: '0.15em' }}>{unit}</span>}
            </div>}
          </div>
        );
      })}
      {meaningful && (
        <div style={{ ...text, ...(rising ? { left: x } : { right: s.w - x - w, textAlign: 'right' as const }), top: gainTop, opacity: 1 - out }}>
          {gainLabel && <div style={{ fontSize: u * 3.8, height: gainLabelH, lineHeight: 1.35, fontWeight: 500, textShadow: edge(u * 3.8), clipPath: `inset(-20% ${(1 - c.at(growAtMs - 200, 400, ease.wipe)) * 100}% -20% 0)` }}>{gainLabel}</div>}
          <div style={{ color: accent, fontFamily: NUM, fontWeight: 700, fontSize: bigSize, opacity: c.at(growAtMs, 250), lineHeight: 1.12, letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums', textShadow: edge(bigSize, '0,0,0', 0.35), translate: `0 ${(1 - c.at(growAtMs, 420)) * bigSize * 0.3 + out * bigSize * 0.3}px` }}>
            {big}<span style={{ fontFamily: TEXT, fontWeight: 900, fontSize: '0.34em', marginLeft: '0.14em' }}>{bigUnit}</span>
          </div>
        </div>
      )}
      {source && <div style={{ ...text, left: x, top: bottom - u * 3.2, fontSize: u * 2.5, lineHeight: 1.3, opacity: 0.72 * c.at(showAtMs + 500, 600) * (1 - out), textShadow: edge(u * 2.5) }}>{source}</div>}
    </AbsoluteFill>
  );
}
