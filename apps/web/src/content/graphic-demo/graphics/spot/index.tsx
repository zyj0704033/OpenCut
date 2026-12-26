import { useLayoutEffect, useRef } from 'react';
import { AbsoluteFill } from 'remotion';
import { Canvas, Draw, Shade, bounds, clamp, ease, edge, font, lerp, measure, place, smoothTrack, trackAt, useClock, useFit, useStage, type TrackPoint } from '@opencut/kit';

const TEXT = font('noto-sans-sc');

interface Props {
  /** 目标的中心与大小，0..1，左上角为原点。graphic_context 给出的轨迹可直接填 */
  track: TrackPoint[];
  title: string; note: string; showAtMs: number; noteAtMs: number;
  /** 地球落进黑子的时刻，以及它的直径与黑子高度之比：0.176 为真实比例 */
  landAtMs: number; earth: number;
  reach: number; ring: number; accent: string; ink: string; shade: number;
}
/** 圆上的一段弧，角度从正右方顺时针 */
const arc = (x: number, y: number, r: number, from: number, sweep: number) => { const p = (a: number) => `${(x + Math.cos(a) * r).toFixed(2)} ${(y + Math.sin(a) * r).toFixed(2)}`; return `M${p(from)}A${r.toFixed(2)} ${r.toFixed(2)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${p(from + sweep)}`; };

const mixed = (a: readonly number[], b: readonly number[], t: number) => a.map((v, i) => lerp(v, b[i]!, t));
const step = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const cell = (x: number, y: number, z: number) => { const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return v - Math.floor(v); };
/** 三维的平滑噪声，几层叠加出海岸线和云 */
function cloud(x: number, y: number, z: number, layers: number): number {
  let sum = 0, size = 0.5, all = 0;
  for (let k = 0; k < layers; k++) {
    const i = Math.floor(x), j = Math.floor(y), l = Math.floor(z), u = step(0, 1, x - i), v = step(0, 1, y - j), w = step(0, 1, z - l);
    const plane = (q: number) => lerp(lerp(cell(i, j, q), cell(i + 1, j, q), u), lerp(cell(i, j + 1, q), cell(i + 1, j + 1, q), u), v);
    sum += size * lerp(plane(l), plane(l + 1), w); all += size; size /= 2; x = x * 2.03 + 7; y = y * 2.03 + 3; z = z * 2.03 + 11;
  }
  return sum / all;
}
const DOTS = 200, WIDE = 1.16;
/** 按真实比例画的地球：逐点算出海陆、云层、背光面，边上一层很淡的大气 */
function Earth({ x, y, r, turn }: { x: number; y: number; r: number; turn: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const g = ref.current!.getContext('2d')!, image = g.createImageData(DOTS, DOTS), cos = Math.cos(turn), sin = Math.sin(turn);
    for (let i = 0; i < DOTS * DOTS; i++) {
      const px = (((i % DOTS) + 0.5) / DOTS * 2 - 1) * WIDE, py = -((Math.floor(i / DOTS) + 0.5) / DOTS * 2 - 1) * WIDE, d = Math.hypot(px, py), light = px * -0.5 + py * 0.52;
      const put = (c: readonly number[], a: number) => { for (let k = 0; k < 3; k++) image.data[i * 4 + k] = 255 * clamp(c[k]!) ** (1 / 2.2); image.data[i * 4 + 3] = 255 * clamp(a); };
      if (d > 1) { put([0.25, 0.5, 1], 0.5 * Math.exp(-(d - 1) * 26) * step(-0.5, 0.7, light)); continue; }
      const pz = Math.sqrt(1 - d * d), sx = px * cos + pz * sin, sz = pz * cos - px * sin, ground = cloud(sx * 1.7 + 5.2, py * 1.7 + 1.4, sz * 1.7 + 8.1, 5), sky = cloud(sx * 2.6 + ground * 1.2 + 31, py * 4.6 + 9, sz * 2.6 + 4, 5);
      const land = step(0.51, 0.535, ground), dry = step(0.35, 0.6, cloud(sx * 3 + 40, py * 3, sz * 3, 3)), shore = step(0.44, 0.52, ground);
      let c = mixed(mixed([0.008, 0.035, 0.12], [0.02, 0.12, 0.24], shore), mixed([0.05, 0.1, 0.03], [0.26, 0.19, 0.09], dry), land);
      c = mixed(c, [0.75, 0.8, 0.85], step(0.8, 0.92, Math.abs(py) + ground * 0.12));
      c = mixed(c, [0.85, 0.88, 0.92], step(0.52, 0.7, sky) * 0.92);
      const day = clamp(light + pz * 0.69) ** 0.8 * 1.35 + 0.01, rim = (1 - pz) ** 3;
      put(c.map((v, k) => v * day + [0.06, 0.18, 0.42][k]! * rim * day * 1.4), Math.min(1, (1 - d) * DOTS * 0.4 + 0.6));
    }
    g.putImageData(image, 0, 0);
  }, [turn]);
  return <canvas ref={ref} width={DOTS} height={DOTS} style={{ position: 'absolute', left: x - r * WIDE, top: y - r * WIDE, width: r * WIDE * 2, height: r * WIDE * 2 }} />;
}

/**
 * 为这个镜头单独做的标注：圈住黑子，再把一颗同比例的地球放进去。
 * 圈和地球跟着镜头里的黑子走，文字停在日面以外的暗处不动。
 */
export default function TrackCallout({ track, title, note, showAtMs, noteAtMs, landAtMs, earth, reach, ring, accent, ink, shade }: Props) {
  const c = useClock(), s = useStage(), { u, safe } = s, path = smoothTrack(track), here = trackAt(path, c.ms, s);
  // 位置按整段轨迹的外框定一次，不会中途跳到另一边
  const spots = path.filter((p) => p.ms <= c.durationMs + 200).map((p) => trackAt(path, p.ms, s)), area = bounds(spots, Math.max(...spots.map((p) => Math.max(p.w, p.h))) / 2);
  const room = s.portrait ? safe.w * 0.62 : safe.w * 0.4, titleSize = useFit(title, { family: TEXT, weight: 900, width: room, max: u * 7.6 }), noteSize = useFit(note || ' ', { family: TEXT, weight: 500, width: room * 1.1, max: u * 3.9 });
  // 说明前面放着一颗地球，大小与眼前的黑子同比例；镜头推近后它要等飞过去才跟着变大
  const size0 = trackAt(path, noteAtMs, s), er0 = (Math.max(size0.w, size0.h) * earth) / 2, inset = er0 * 3.1;
  const w = Math.max(measure(title, { family: TEXT, weight: 900, size: titleSize }), measure(note, { family: TEXT, weight: 500, size: noteSize }) + inset) * 1.02, h = titleSize * 1.35 + (note ? noteSize * 2.1 : 0), gap = u * reach;
  const box = place({ w, h }, { around: area, within: safe, gap, prefer: s.portrait ? ['bottom', 'top'] : ['right', 'left', 'top', 'bottom'] });
  // 放在左右时，文字略高于目标，引线有一个折角；放在上下时，引线像旗杆一样立在文字左边
  const pole = box.side === 'top' || box.side === 'bottom', bx = pole ? clamp(area.x + area.w / 2 + u * 2.2, safe.x + u * 2.2, Math.max(safe.x + u * 2.2, safe.x + safe.w - w)) : box.x, by = clamp(box.y - (pole ? 0 : u * 9), safe.y, safe.y + safe.h - h), ruleY = by + titleSize * 1.32, toRight = pole || bx + w / 2 >= here.x;

  const lock = c.at(showAtMs, 620), out = c.exit(340, 160), r = Math.max(u * 3, (Math.max(here.w, here.h) / 2) * ring) * lerp(2.1, 1, lock) * (1 + 0.012 * c.drift(2)), turn = lerp(-2.4, 0, lock) + c.ms * 0.00012;
  const visible = clamp(8 * Math.min(here.x / s.w + 0.06, 1.06 - here.x / s.w, here.y / s.h + 0.06, 1.06 - here.y / s.h));
  // 引线：从圈边斜着出来，再平着接到文字下的横线
  const near = pole ? bx - u * 2.2 : toRight ? bx : bx + w, far = toRight ? bx + w : bx, dx = near - here.x, bend = pole ? 1 : 0.6, dy = ruleY - here.y, len = Math.hypot(dx * bend, dy) || 1, sx = here.x + ((dx * bend) / len) * r, sy = here.y + (dy / len) * r;
  const elbow = pole ? near : here.x + dx * 0.72, leader = `M${sx} ${sy}L${elbow} ${ruleY}H${far}`, reachP = c.at(showAtMs + 300, 700, ease.inOut), show = c.at(showAtMs + 620, 560), say = c.at(noteAtMs, 600);
  // 地球先停在说明旁边，说到「地球」时飞进黑子
  const rowY = ruleY + noteSize * 1.12, fly = c.hit(landAtMs, 520, ease.inOut), er = lerp(er0, (Math.max(here.w, here.h) * earth) / 2, fly), ex = lerp(bx + er0 * 1.2, here.x, fly), ey = lerp(rowY, here.y, fly) - Math.sin(fly * Math.PI) * u * 7, pop = c.spring(noteAtMs + 120), landed = c.at(landAtMs, 700);

  return (
    <AbsoluteFill style={{ fontFamily: TEXT, opacity: visible }}>
      {shade > 0 && <div style={{ opacity: show * (1 - out) }}><Shade rect={{ x: bx, y: by, w, h }} strength={shade} spread={0.9} /></div>}
      <Canvas w={s.w} h={s.h} style={{ filter: `drop-shadow(0 0 ${u * 0.35}px rgba(0,0,0,.45))` }}>
        <g opacity={clamp(lock * 2)}>
          {[[0.2, 2.5], [3.1, 1.15], [4.62, 1.6]].map(([a, b], i) => <Draw key={i} d={arc(here.x, here.y, r, a! + turn, b!)} to={lock} from={out} stroke={accent} strokeWidth={s.hair * 2.1} />)}
          {[0, 1, 2, 3].map((i) => { const a = (i * Math.PI) / 2, k = 1 - c.exit(300); return <line key={i} x1={here.x + Math.cos(a) * r * 1.07} y1={here.y + Math.sin(a) * r * 1.07} x2={here.x + Math.cos(a) * r * (1.07 + 0.12 * lock * k)} y2={here.y + Math.sin(a) * r * (1.07 + 0.12 * lock * k)} stroke={ink} strokeWidth={s.hair * k} />; })}
        </g>
        <Draw d={leader} to={reachP} from={c.exit(400)} stroke={ink} strokeWidth={s.hair * 1.3} />
        {reachP > 0 && <circle cx={sx} cy={sy} r={u * 0.55 * (1 - out)} fill={accent} />}
        {pop > 0 && <>
          <circle cx={here.x} cy={here.y} r={er * lerp(1, 2.6, landed)} fill="none" stroke="#BFE2FF" strokeWidth={s.hair * (1 - landed)} opacity={fly >= 1 ? (1 - landed) * 0.7 : 0} />
          <circle cx={bx + er0 * 1.2} cy={rowY} r={er0 * 0.94} fill="none" stroke={ink} strokeWidth={s.hair * 0.7} strokeDasharray={`${er0 * 0.3} ${er0 * 0.29}`} opacity={clamp(fly * 4) * 0.7 * (1 - out)} />
        </>}
      </Canvas>
      {pop > 0 && out < 1 && <Earth x={ex} y={ey} r={er * pop * (1 - out)} turn={0.5 + c.ms * 0.00009} />}
      {/* 标题从横线后面升起来，说明随后从横线下面落下 */}
      <div style={{ position: 'absolute', left: bx, top: by, width: w, height: ruleY - by, overflow: 'hidden', textAlign: toRight ? 'left' : 'right' }}>
        <div style={{ fontSize: titleSize, fontWeight: 900, lineHeight: 1.3, whiteSpace: 'nowrap', color: ink, textShadow: edge(titleSize), translate: `0 ${(1 - show + out) * 110}%` }}>{title}</div>
      </div>
      {note && <div style={{ position: 'absolute', left: bx, top: ruleY + s.hair, width: w, overflow: 'hidden', textAlign: toRight ? 'left' : 'right' }}>
        <div style={{ fontSize: noteSize, fontWeight: 500, lineHeight: 1.5, paddingTop: noteSize * 0.35, whiteSpace: 'nowrap', color: ink, textShadow: edge(noteSize), paddingLeft: inset, translate: `0 ${-(1 - say + out) * 110}%` }}>{note}</div>
      </div>}
    </AbsoluteFill>
  );
}
