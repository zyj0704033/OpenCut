import { AbsoluteFill } from 'remotion';
import { Canvas, Draw, Shade, bounds, clamp, ease, edge, font, lerp, place, smoothTrack, trackAt, useClock, useFit, useStage, type TrackPoint } from '@opencut/kit';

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

/** 按真实比例画的地球：海、陆地、云和背光面 */
function Earth({ x, y, r, turn, glow }: { x: number; y: number; r: number; turn: number; glow: number }) {
  const land = ['M-.62-.52C-.4-.74-.1-.7-.06-.5S-.26-.3-.2-.12-.4.02-.5-.1-.76-.3-.62-.52Z', 'M-.22.12C-.02.04.12.2.06.4S-.06.8-.16.74-.3.24-.22.12Z', 'M.3-.6C.6-.74.96-.5.9-.2S.66.1.5-.04.12-.42.3-.6Z', 'M.5.3C.66.2.84.32.76.5S.42.5.5.3Z'];
  return (
    <g transform={`translate(${x} ${y}) scale(${r})`}>
      <circle r={1 + 0.16 * glow} fill="none" stroke="#D8F3FF" strokeWidth={0.09} opacity={glow} />
      <clipPath id="earth"><circle r={1} /></clipPath>
      <g clipPath="url(#earth)">
        <rect x={-1} y={-1} width={2} height={2} fill="#1F6FE0" />
        <g transform={`translate(${turn} 0)`} fill="#5FBF6A">{land.map((d) => <path key={d} d={d} />)}</g>
        <path d="M-1-.2C-.5-.42-.1-.1.4-.28S.9-.2 1-.1M-1 .5C-.6.36-.2.62.2.5S.8.62 1 .52" stroke="#fff" strokeWidth={0.13} strokeLinecap="round" fill="none" opacity={0.85} />
        <circle cx={-0.45} cy={0.35} r={1.25} fill="none" stroke="#04122E" strokeWidth={0.7} opacity={0.45} />
      </g>
    </g>
  );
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
  const w = Math.max([...title].length * titleSize, ([...note].length + 1.6) * noteSize) * 1.02, h = titleSize * 1.35 + (note ? noteSize * 2.1 : 0), gap = u * reach;
  const box = place({ w, h }, { around: area, within: safe, gap, prefer: s.portrait ? ['bottom', 'top'] : ['right', 'left', 'top', 'bottom'] });
  // 放在左右时，文字略高于目标，引线有一个折角；放在上下时，引线像旗杆一样立在文字左边
  const pole = box.side === 'top' || box.side === 'bottom', bx = pole ? clamp(area.x + area.w / 2 + u * 2.2, safe.x + u * 2.2, Math.max(safe.x + u * 2.2, safe.x + safe.w - w)) : box.x, by = clamp(box.y - (pole ? 0 : u * 9), safe.y, safe.y + safe.h - h), ruleY = by + titleSize * 1.32, toRight = pole || bx + w / 2 >= here.x;

  const lock = c.at(showAtMs, 620), out = c.exit(340, 160), r = Math.max(u * 3, (Math.max(here.w, here.h) / 2) * ring) * lerp(2.1, 1, lock) * (1 + 0.012 * c.drift(2)), turn = lerp(-2.4, 0, lock) + c.ms * 0.00012;
  const visible = clamp(8 * Math.min(here.x / s.w + 0.06, 1.06 - here.x / s.w, here.y / s.h + 0.06, 1.06 - here.y / s.h));
  // 引线：从圈边斜着出来，再平着接到文字下的横线
  const near = pole ? bx - u * 2.2 : toRight ? bx : bx + w, far = toRight ? bx + w : bx, dx = near - here.x, bend = pole ? 1 : 0.6, dy = ruleY - here.y, len = Math.hypot(dx * bend, dy) || 1, sx = here.x + ((dx * bend) / len) * r, sy = here.y + (dy / len) * r;
  const elbow = pole ? near : here.x + dx * 0.72, leader = `M${sx} ${sy}L${elbow} ${ruleY}H${far}`, reachP = c.at(showAtMs + 300, 700, ease.inOut), show = c.at(showAtMs + 620, 560), say = c.at(noteAtMs, 600);
  // 地球先停在说明旁边，说到「地球」时飞进黑子
  const er = (Math.max(here.w, here.h) * earth) / 2, rowY = ruleY + noteSize * 1.12, fly = c.hit(landAtMs, 460, ease.inOut), ex = lerp(bx + er * 1.2, here.x, fly), ey = lerp(rowY, here.y, fly) - Math.sin(fly * Math.PI) * u * 7, pop = c.spring(noteAtMs + 120), landed = c.at(landAtMs, 700);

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
          <circle cx={here.x} cy={here.y} r={er * lerp(1, 4.2, landed)} fill="none" stroke="#D8F3FF" strokeWidth={s.hair * (1 - landed)} opacity={fly >= 1 ? 1 - landed : 0} />
          <circle cx={bx + er * 1.2} cy={rowY} r={er * 0.94} fill="none" stroke={ink} strokeWidth={s.hair * 0.7} strokeDasharray={`${er * 0.3} ${er * 0.29}`} opacity={clamp(fly * 4) * 0.7 * (1 - out)} />
          <Earth x={ex} y={ey} r={er * pop * (1 - out)} turn={-0.15 + c.ms * 0.00006} glow={0.9} />
        </>}
      </Canvas>
      {/* 标题从横线后面升起来，说明随后从横线下面落下 */}
      <div style={{ position: 'absolute', left: bx, top: by, width: w, height: ruleY - by, overflow: 'hidden', textAlign: toRight ? 'left' : 'right' }}>
        <div style={{ fontSize: titleSize, fontWeight: 900, lineHeight: 1.3, whiteSpace: 'nowrap', color: ink, textShadow: edge(titleSize), translate: `0 ${(1 - show + out) * 110}%` }}>{title}</div>
      </div>
      {note && <div style={{ position: 'absolute', left: bx, top: ruleY + s.hair, width: w, overflow: 'hidden', textAlign: toRight ? 'left' : 'right' }}>
        <div style={{ fontSize: noteSize, fontWeight: 500, lineHeight: 1.5, paddingTop: noteSize * 0.35, whiteSpace: 'nowrap', color: ink, textShadow: edge(noteSize), paddingLeft: er * 3.1, translate: `0 ${-(1 - say + out) * 110}%` }}>{note}</div>
      </div>}
    </AbsoluteFill>
  );
}
