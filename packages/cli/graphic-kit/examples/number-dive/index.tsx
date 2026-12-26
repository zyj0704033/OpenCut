import { useMemo } from 'react';
import { AbsoluteFill } from 'remotion';
import { alpha, clamp, ease, font, lerp, mix, useClock, useGlyphs, useLines, useStage, type Point } from '@opencut/kit';

const NUM = font('oswald'), TITLE = font('noto-serif-sc'), TEXT = font('noto-sans-sc');

interface Stop { label: string; note: string; /** 地图上的位置，横 0–160，纵 0–100；不写就接着上一站往前排 */ x?: number; y?: number; /** 说到这里的时刻 */ ms: number }
interface Props { lead: string; number: string; unit: string; diveAtMs: number; stops: Stop[]; cover: string; paper: string; ink: string; accent: string }

/** 地势：几座山加上细碎的起伏 */
const height = (x: number, y: number) => {
  const hill = (cx: number, cy: number, r: number, h: number) => h * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (r * r));
  return hill(58, 30, 24, 1) + hill(82, 8, 20, 0.7) + hill(138, 22, 26, 1.05) + hill(110, 88, 26, 0.75) + hill(8, 40, 26, 0.6) + hill(40, 100, 30, 0.55) + hill(176, 74, 24, 0.8)
    + 0.2 + 0.2 * Math.sin(x * 0.06 + 1) * Math.sin(y * 0.055 + 0.4) + 0.07 * Math.sin(x * 0.17 + Math.sin(y * 0.11) * 2) * Math.cos(y * 0.19 + 1) + 0.035 * Math.sin(x * 0.41 + y * 0.33);
};
/** 等高线：逐格找出穿过这一高度的线段 */
function contour(level: number, area: { x0: number; x1: number; y0: number; y1: number }, step = 1.4): string {
  let d = '';
  for (let { x0: x } = area; x < area.x1; x += step) for (let { y0: y } = area; y < area.y1; y += step) {
    const corners = [[x, y], [x + step, y], [x + step, y + step], [x, y + step]] as const, h = corners.map(([a, b]) => height(a, b) - level), cuts: string[] = [];
    for (let i = 0; i < 4; i++) { const a = h[i]!, b = h[(i + 1) % 4]!; if (a > 0 !== b > 0) { const t = a / (a - b), p = corners[i]!, q = corners[(i + 1) % 4]!; cuts.push(`${lerp(p[0], q[0], t).toFixed(1)} ${lerp(p[1], q[1], t).toFixed(1)}`); } }
    for (let i = 0; i + 1 < cuts.length; i += 2) d += `M${cuts[i]}L${cuts[i + 1]}`;
  }
  return d;
}
type Placed = Stop & Point;
/** 用户可能删空表格，也可能新加一行只写了地名：补上位置，时刻至少隔开一点 */
function settle(stops: readonly Stop[], from: number): Placed[] {
  const out: Placed[] = [];
  for (const s of stops.length ? stops : [{ label: '', note: '', ms: from }]) { const last = out.at(-1); out.push({ ...s, x: s.x ?? (last ? last.x + 36 : 40), y: s.y ?? (last ? (last.y > 50 ? 30 : 68) : 50), ms: Math.max(s.ms || 0, last ? last.ms + 700 : 0) }); }
  return out;
}
/** 经过各站的路，带一点自然的弯。at 为各站在 points 里的序号 */
function route(stops: readonly Placed[]): { points: Point[]; at: number[] } {
  const points: Point[] = [], at: number[] = [], P = (i: number) => stops[clamp(i, 0, stops.length - 1)]!, N = 40;
  stops.forEach((s, i) => {
    at.push(points.length); points.push({ x: s.x, y: s.y });
    if (i === stops.length - 1) return;
    const [a, b, c, d] = [P(i - 1), s, P(i + 1), P(i + 2)], long = Math.hypot(c.x - b.x, c.y - b.y);
    for (let k = 1; k < N; k++) {
      const t = k / N, f = (p: 'x' | 'y') => 0.5 * (2 * b[p] + (c[p] - a[p]) * t + (2 * a[p] - 5 * b[p] + 4 * c[p] - d[p]) * t * t + (3 * b[p] - a[p] - 3 * c[p] + d[p]) * t ** 3), sway = Math.sin(t * Math.PI) * (Math.sin(t * 9 + i * 2) * 0.05 + Math.sin(t * 23 + i) * 0.018) * long;
      points.push({ x: f('x') - ((c.y - b.y) / long) * sway, y: f('y') + ((c.x - b.x) / long) * sway });
    }
  });
  return { points, at };
}
/** 笔画最厚处的中心与能容下的半径：镜头从这里穿过去，不会碰到字的边 */
function thickest(text: string, size: number, width: number): Point & { r: number } {
  const k = 160 / size, w = Math.ceil(width * k) + 8, h = 220, g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true })!;
  g.font = `700 160px ${NUM}`; g.textBaseline = 'alphabetic'; g.fillText(text, 4, 180);
  const { data } = g.getImageData(0, 0, w, h), far = new Float32Array(w * h);
  let best = { x: w / 2, y: 120, r: 1, score: -1 };
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) { const i = y * w + x; far[i] = data[i * 4 + 3]! > 128 ? Math.min(far[i - 1]!, far[i - w]!, far[i - w - 1]! + 0.4) + 1 : 0; }
  for (let y = h - 2; y > 0; y--) for (let x = w - 2; x > 0; x--) {
    const i = y * w + x; far[i] = Math.min(far[i]!, far[i + 1]! + 1, far[i + w]! + 1, far[i + w + 1]! + 1.4);
    // 一样厚时选靠近正中的，推进的方向更正
    const score = far[i]! - Math.abs(x - w / 2) / w * 5; if (score > best.score) best = { x, y, r: far[i]!, score };
  }
  return { x: (best.x - 4) / k, y: (best.y - 180) / k, r: best.r / k };
}

/**
 * 钻进数字：先是一块色板，数字是镂空的窗，里面隐约有东西在动；说到关键处镜头从笔画里穿过去，
 * 里面是一张地图，跟着口播一站一站走；走完拉高看全程，再从终点打开，回到实拍。
 * 它自成一个镜头，盖住整幅画面，持续到这句话说完。各站的位置画在自己的坐标里，换成时间轴、剖面图同样成立。
 */
export default function NumberDive({ lead, number, unit, diveAtMs, stops: given, cover, paper, ink, accent }: Props) {
  const c = useClock(), s = useStage(), { u } = s, id = 'cut', stops = useMemo(() => settle(given, diveAtMs), [given, diveAtMs]);
  useGlyphs(number, NUM, 700); useGlyphs(stops.map((p) => p.label).join(''), TITLE, 900);
  const { size, width } = useLines([number], { family: NUM, weight: 700, width: s.w * 0.8, max: u * 62 }), head = useLines(lead, { family: TITLE, weight: 700, width: s.w * 0.7, max: u * 7 });
  const hole = useMemo(() => thickest(number, size, width), [number, size, width]);

  const xs = stops.map((p) => p.x), ys = stops.map((p) => p.y), box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }, way = useMemo(() => route(stops), [stops]);
  // 只画镜头会经过的范围
  const lines = useMemo(() => { const m = s.portrait ? { x: 30, y: 90 } : { x: 62, y: 44 }, area = { x0: box.x0 - m.x, x1: box.x1 + m.x, y0: box.y0 - m.y, y1: box.y1 + m.y }; return Array.from({ length: 11 }, (_, i) => ({ major: i % 4 === 1, d: contour(0.12 + i * 0.1, area) })); }, [stops, s.portrait]);

  // ---------- 镜头 ----------
  const dive = c.at(diveAtMs, 1050, ease.in), landed = diveAtMs + 1050, last = stops.at(-1)?.ms ?? landed, openAt = c.durationMs - 620, wideAt = Math.min(Math.max(last + 900, landed), openAt - 1500);
  const near = (s.portrait ? s.w / 46 : s.w / 74);
  const wide = Math.min((s.w * 0.7) / Math.max(20, box.x1 - box.x0), (s.h * 0.44) / Math.max(20, box.y1 - box.y0));
  const views = [...stops.map((p, i) => ({ x: p.x, y: p.y, k: near, ms: i ? p.ms : landed })), { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, k: wide, ms: wideAt + 1000 }];
  const travel = (i: number) => Math.min(1100, Math.max(300, (views[i]!.ms - views[i - 1]!.ms) * 0.8));
  let view = { ...views[0]! }, walked = 0;
  for (let i = 1; i < views.length; i++) {
    const v = views[i]!, t = c.at(v.ms - travel(i), travel(i), ease.inOut); if (t <= 0) break;
    const from = view; view = { x: lerp(from.x, v.x, t), y: lerp(from.y, v.y, t), k: Math.exp(lerp(Math.log(from.k), Math.log(v.k), t)), ms: 0 };
    if (i < stops.length) walked = lerp(way.at[i - 1]!, way.at[i]!, t);
  }
  // 穿过去之前，窗里的地图离得远些，一直缓缓地移动；最后从终点打开时再往前冲一点
  const open = c.at(openAt, 620, ease.in), k = view.k * lerp(0.62 + c.ms * 0.00004, 1, c.at(diveAtMs, 1500, ease.inOut)) * (1 + open * 0.9);
  const mid = { x: s.w * 0.5, y: s.h * (s.portrait ? 0.44 : lerp(0.5, 0.58, c.at(wideAt - 100, 1100, ease.inOut))) }, at = (p: Point) => ({ x: mid.x + (p.x - view.x) * k, y: mid.y + (p.y - view.y) * k });
  const drawn = way.points.slice(0, Math.floor(walked) + 1), end = at(drawn.at(-1) ?? way.points[0] ?? { x: 0, y: 0 });
  const trail = drawn.map((p, i) => `${i ? 'L' : 'M'}${at(p).x.toFixed(1)} ${at(p).y.toFixed(1)}`).join('');

  // ---------- 色板 ----------
  const scale = 1 + (Math.exp(dive * Math.log((Math.hypot(s.w, s.h) * 0.75) / hole.r)) - 1), enter = c.at(0, 420, ease.wipe), rise = c.at(120, 620);
  const left = (s.w - width) / 2, base = s.h * 0.5 + size * 0.4, focus = { x: left + hole.x, y: base + hole.y }, aim = { x: lerp(focus.x, s.w / 2, dive), y: lerp(focus.y, s.h / 2, dive) };
  const front = scale < (Math.hypot(s.w, s.h) * 0.74) / hole.r;

  return (
    <AbsoluteFill style={{ clipPath: enter < 1 ? `inset(0 0 ${(1 - enter) * 100}% 0)` : undefined, ...(open > 0 ? { maskImage: `radial-gradient(circle at ${end.x}px ${end.y}px, transparent ${open * Math.hypot(s.w, s.h)}px, #000 ${open * Math.hypot(s.w, s.h) + 2}px)` } : {}) }}>
      <AbsoluteFill style={{ background: paper }} />
      <svg width={s.w} height={s.h} style={{ position: 'absolute' }}>
        <g transform={`translate(${mid.x - view.x * k} ${mid.y - view.y * k}) scale(${k})`} fill="none" stroke={ink} strokeLinecap="round">
          {lines.map((l, i) => <path key={i} d={l.d} strokeWidth={(l.major ? u * 0.26 : u * 0.13) / k} opacity={l.major ? 0.34 : 0.2} />)}
          {Array.from({ length: 16 }, (_, i) => <path key={i} d={`M${i * 20 - 60} -120V220M-60 ${i * 20 - 100}H240`} strokeWidth={(u * 0.1) / k} opacity={0.16} />)}
        </g>
        {drawn.length > 1 && <><path d={trail} fill="none" stroke={paper} strokeWidth={u * 2.2} strokeLinejoin="round" strokeLinecap="round" /><path d={trail} fill="none" stroke={accent} strokeWidth={u * 1.05} strokeLinejoin="round" strokeLinecap="round" /></>}
        {stops.map((p, i) => { const q = at(p), pop = c.spring(i ? p.ms - 60 : landed - 200, { bounce: 0.2 }); return pop > 0 && <g key={i} transform={`translate(${q.x} ${q.y}) scale(${pop})`}><circle r={u * 1.9} fill={paper} /><circle r={u * 1.3} fill={accent} /><circle r={u * 0.5} fill={paper} /></g>; })}
      </svg>
      {stops.map((p, i) => {
        const q = at(p), from = i ? p.ms : landed - 100, show = c.at(from - 40, 460), all = c.at(wideAt, 700), note = c.at(from + 160, 420) * (1 - all), next = stops[i + 1]?.ms, gone = next === undefined ? 0 : c.at(next - 700, 300) * (1 - all);
        // 拉远后字小一号，挪到圆点上方或下方：山口写在上面，谷地写在下面，不压着路
        const label = u * lerp(9, 5.2, all), up = p.y <= ((stops[i - 1] ?? stops[i + 1] ?? p).y + (stops[i + 1] ?? stops[i - 1] ?? p).y) / 2, halo = u * 0.5;
        return show > 0 && (
          <div key={i} style={{ position: 'absolute', left: q.x, top: q.y, whiteSpace: 'nowrap', opacity: 1 - gone, color: ink, translate: `calc(${lerp(0, -50, all)}% + ${lerp(3, 0, all) * u}px) calc(${lerp(-62, up ? -100 : 0, all)}% + ${lerp(0, up ? -2.6 : 2.6, all) * u}px)`, textShadow: [0, 1, 2, 3, 4, 5, 6, 7].map((a) => `${Math.cos((a * Math.PI) / 4) * halo}px ${Math.sin((a * Math.PI) / 4) * halo}px ${halo * 0.4}px ${paper}`).join(',') }}>
            <div style={{ overflow: 'hidden' }}><div style={{ fontFamily: TITLE, fontWeight: 900, fontSize: label, lineHeight: 1.2, translate: `0 ${(1 - show) * 105}%` }}>{p.label}</div></div>
            {note > 0 && p.note && <div style={{ fontFamily: TEXT, fontWeight: 500, fontSize: u * 3.6, lineHeight: 1.4, opacity: note }}>{p.note}</div>}
          </div>
        );
      })}
      {/* 看全程时再报一遍总数 */}
      <div style={{ position: 'absolute', left: s.safe.x, top: s.safe.y, color: ink, opacity: 1 - open, clipPath: `inset(-20% ${(1 - c.at(wideAt + 500, 600, ease.wipe)) * 100}% -20% 0)`, whiteSpace: 'nowrap' }}>
        <div style={{ fontFamily: TITLE, fontWeight: 700, fontSize: u * 4.2 }}>{lead}</div>
        <div style={{ fontFamily: NUM, fontWeight: 700, fontSize: u * 13, lineHeight: 1.15, color: accent }}>{number}<span style={{ fontFamily: TITLE, fontSize: '0.34em', marginLeft: '0.2em' }}>{unit}</span></div>
      </div>
      {front && (
        <svg width={s.w} height={s.h} style={{ position: 'absolute' }}>
          <mask id={id} maskUnits="userSpaceOnUse" x={0} y={0} width={s.w} height={s.h}>
            <rect width={s.w} height={s.h} fill="#fff" />
            <g transform={`translate(${aim.x} ${aim.y}) scale(${scale}) translate(${-focus.x} ${-focus.y})`}><text x={left} y={base + (1 - rise) * u * 6} fontFamily={NUM} fontWeight={700} fontSize={size} fill="#000" opacity={rise}>{number}</text></g>
          </mask>
          <rect width={s.w} height={s.h} fill={cover} mask={`url(#${id})`} />
          <g transform={`translate(${aim.x} ${aim.y}) scale(${scale}) translate(${-focus.x} ${-focus.y})`} opacity={1 - clamp(dive * 5)}>
            <text x={left} y={base - size * 0.98} fontFamily={TITLE} fontWeight={700} fontSize={head.size} letterSpacing="0.08em" fill={mix(paper, cover, 0.12)} opacity={c.at(200, 600)}>{head.lines.join('')}</text>
            <text x={left + width} y={base + size * 0.24} textAnchor="end" fontFamily={TITLE} fontWeight={700} fontSize={u * 7} fill={accent} opacity={c.at(500, 600)}>{unit}</text>
          </g>
          {/* 窗的内侧压一道暗边，数字才有厚度 */}
          <g transform={`translate(${aim.x} ${aim.y}) scale(${scale}) translate(${-focus.x} ${-focus.y})`}><text x={left} y={base + (1 - rise) * u * 6} fontFamily={NUM} fontWeight={700} fontSize={size} fill="none" stroke={alpha('#000000', 0.35)} strokeWidth={u * 0.5} opacity={rise * (1 - clamp(dive * 3))}>{number}</text></g>
        </svg>
      )}
    </AbsoluteFill>
  );
}
