import { AbsoluteFill } from 'remotion';
import { alpha, clamp, ease, edge, font, lerp, measure, mix, useClock, useGlyphs, useStage } from '@opencut/kit';

const TITLE = font('noto-serif-sc'), NUM = font('oswald');

interface Row { label: string; /** 真实大小，单位一致即可 */ size: number; text: string; ms: number }
interface Props { rows: Row[]; sky: string; glow: string; stone: string; accent: string; ink: string }
type V3 = readonly [number, number, number];

/**
 * 一路拉远：几样东西按真实比例立在同一片地面上，说到下一个，镜头就往后退到装得下它为止，
 * 刚才那个巨物缩成脚边的一粒。差几十倍、几千倍时，柱状图画不出来，退后就看得见。
 * 透视是自己算的：先把镜头放在哪、朝哪看想清楚，再把每个点投到画面上，深度、遮挡和影子才对。
 */
export default function PullBack({ rows, sky, glow, stone, accent, ink }: Props) {
  const c = useClock(), s = useStage(), { u } = s, out = c.exit(420);
  useGlyphs(rows.map((r) => r.text).join(''), NUM, 700); useGlyphs(rows.map((r) => r.label + r.text).join(''), TITLE, 900);
  // 站位：每一个都立在前一个的右后方，间距随自己的大小走
  let edgeX = 0;
  const things = rows.filter((r) => r.size > 0).map((r) => { const h = r.size, w = h * 0.34, x = edgeX + h * 0.16 + w / 2; edgeX = x + w / 2; return { ...r, h, w, x, z: h * 0.3 }; });

  // ---------- 镜头：距离随眼前这一个的高度走，按倍数过渡，快慢才均匀 ----------
  const focal = s.h * 1.15, tall = s.portrait ? 0.4 : 0.56, side = s.portrait ? 0.02 : 0.13;
  const shots = things.map((t) => ({ far: (t.h * focal) / (s.h * tall), x: t.x, h: t.h, ms: t.ms }));
  let cam = shots[0] ?? { far: 1, x: 0, h: 1, ms: 0 };
  shots.forEach((v, i) => {
    if (!i) return;
    const jump = Math.log(v.far / shots[i - 1]!.far), long = clamp(600 + jump * 170, 700, 1500), t = c.at(v.ms - long * 0.55, long, ease.inOut); if (t <= 0) return;
    const far = Math.exp(lerp(Math.log(cam.far), Math.log(v.far), t)), k = (far - cam.far) / (v.far - cam.far || 1);
    cam = { far, x: lerp(cam.x, v.x, k), h: lerp(cam.h, v.h, k), ms: 0 };
  });
  const push = 1 - 0.035 * c.at(0, c.durationMs, ease.linear), far = cam.far * push, yaw = 0.42 - 0.05 * (c.ms / c.durationMs), sin = Math.sin(yaw), cos = Math.cos(yaw);
  const eye = { x: cam.x + side * 0.1 * far - sin * far, y: cam.h * 0.16 + far * 0.015, z: -cos * far }, horizon = s.h * (s.portrait ? 0.62 : 0.72);
  /** 世界坐标 → 画面。d 为离镜头多远 */
  const P = ([x, y, z]: V3) => { const dx = x - eye.x, dz = z - eye.z, d = dx * sin + dz * cos, r = dx * cos - dz * sin, near = Math.max(d, far * 0.02); return { x: s.w * (0.5 - side) + (r / near) * focal, y: horizon - ((y - eye.y) / near) * focal, d }; };
  const poly = (points: readonly V3[]) => points.map((p) => { const q = P(p); return `${clamp(q.x, -1e4, 1e4).toFixed(1)},${clamp(q.y, -1e4, 1e4).toFixed(1)}`; }).join(' ');
  // 还没说到的先是远处的剪影，说到时才亮起来
  const now = things.findLastIndex((t) => c.ms >= t.ms - 80), haze = (d: number) => clamp(1 - Math.exp(-Math.max(0, d / far - 0.6) * 0.42)), floor = mix(sky, glow, 0.16);

  // 地面方格：随镜头退远换成大一号的格子，淡入淡出接上，看着像一直在退
  const tier = Math.log10(far) - 0.4, grid = [Math.floor(tier), Math.floor(tier) + 1].map((e) => ({ step: 10 ** e, show: e === Math.floor(tier) ? 1 - (tier - Math.floor(tier)) : 1 }));

  return (
    <AbsoluteFill style={{ opacity: c.at(0, 350) * (1 - out) }}>
      <AbsoluteFill style={{ background: `linear-gradient(${sky} 0, ${mix(sky, glow, 0.35)} ${(horizon / s.h) * 72}%, ${mix(glow, '#ffffff', 0.18)} ${(horizon / s.h) * 100}%, ${mix(floor, glow, 0.45)} ${(horizon / s.h) * 100}%, ${floor} ${(horizon / s.h) * 100 + 9}%, ${mix(sky, '#000000', 0.35)} 100%)` }} />
      <svg width={s.w} height={s.h} style={{ position: 'absolute' }}>
        <defs><linearGradient id="fade" x1="0" y1={horizon} x2="0" y2={horizon + s.h * 0.2} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={ink} stopOpacity="0" /><stop offset="1" stopColor={ink} stopOpacity=".22" /></linearGradient></defs>
        {grid.map(({ step, show }) => {
          const cx = Math.round((eye.x + sin * far) / step) * step, cz = Math.round((cos * far * 0.4 + eye.z) / step) * step, lines: string[] = [], reach = step * 60;
          for (let i = -60; i <= 60; i++) for (const [a, b] of [[[cx + i * step, 0, cz - reach], [cx + i * step, 0, cz + reach]], [[cx - reach, 0, cz + i * step], [cx + reach, 0, cz + i * step]]] as [V3, V3][]) {
            // 只留镜头前面的一截
            const da = P(a).d, db = P(b).d, lim = far * 0.08; if (da < lim && db < lim) continue;
            const cut = (p: V3, q: V3, dp: number, dq: number): V3 => (dp >= lim ? p : [lerp(p[0], q[0], (lim - dp) / (dq - dp)), 0, lerp(p[2], q[2], (lim - dp) / (dq - dp))]), m = P(cut(a, b, da, db)), n = P(cut(b, a, db, da));
            lines.push(`M${m.x.toFixed(1)} ${m.y.toFixed(1)}L${n.x.toFixed(1)} ${n.y.toFixed(1)}`);
          }
          return <path key={step} d={lines.join('')} stroke="url(#fade)" strokeWidth={s.hair * 0.8} opacity={show} fill="none" />;
        })}
        {[...things.keys()].reverse().map((i) => {
          const t = things[i]!, grow = i ? 1 : c.at(100, 700), [x0, x1, z0, z1, h] = [t.x - t.w / 2, t.x + t.w / 2, t.z, t.z + t.w, t.h * grow], q = P([t.x, 0, t.z]); if (q.d < far * 0.03) return null;
          const hot = i === now ? c.at(t.ms - 80, 500) : i < now ? 1 - c.at(things[now]!.ms - 80, 500) : 0, base = mix(i > now ? mix(stone, sky, 0.82) : stone, accent, hot), air = haze(q.d) * (i > now ? 0.35 : 0.8), tint = (v: string) => mix(v, mix(glow, sky, 0.3), air), long = h * 1.5;
          const front: V3[] = [[x0, 0, z0], [x1, 0, z0], [x1, h, z0], [x0, h, z0]], left: V3[] = [[x0, 0, z0], [x0, 0, z1], [x0, h, z1], [x0, h, z0]], id = `f${i}`, top = P([t.x, h, z0]).y;
          return (
            <g key={i}>
              <linearGradient id={id} x1="0" x2="0" y1={top} y2={q.y} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={tint(mix(base, '#ffffff', 0.12))} /><stop offset="1" stopColor={tint(mix(base, glow, 0.25))} /></linearGradient>
              <polygon points={poly([[x0, 0, z0], [x1, 0, z0], [x1 + long, 0, z0 - long * 0.42], [x0 + long, 0, z0 - long * 0.42]])} fill="#05070F" opacity={0.34 * (1 - air)} />
              <polygon points={poly(left)} fill={tint(mix(base, sky, 0.62))} />
              <polygon points={poly(front)} fill={`url(#${id})`} />
              {eye.y > h && <polygon points={poly([[x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1]])} fill={tint(mix(base, '#ffffff', 0.35))} />}
            </g>
          );
        })}
      </svg>
      {things.map((t, i) => {
        const show = c.at(t.ms - 40, 520), top = P([t.x + t.w / 2, t.h, t.z]), foot = P([t.x, 0, t.z]), gone = things[i + 1] ? c.at(things[i + 1]!.ms - 350, 450) : 0; if (show <= 0) return null;
        // 正在说的写在旁边，大字；说过的缩成脚边一粒，用一根细线从上面标出来
        const name = u * (s.portrait ? 6 : 7), big = u * (s.portrait ? 13 : 17), wide = Math.max(measure(t.label, { family: TITLE, weight: 900, size: name }), measure(t.text, { family: `${NUM},${TITLE}`, weight: 700, size: big })), px = Math.min(top.x + u * 4, s.w - u * 5 - wide), lift = u * (5 + (now - 1 - i) * 5.4), tag = i < now && foot.x > u * 4 && gone > 0.6;
        return (
          <div key={i} style={{ position: 'absolute', inset: 0, color: ink, whiteSpace: 'nowrap' }}>
            {gone < 1 && <div style={{ position: 'absolute', left: Math.max(s.safe.x, px), top: Math.max(s.safe.y, s.portrait ? top.y - u * 27 : top.y + u * 2), opacity: 1 - gone }}>
              <div style={{ overflow: 'hidden' }}><div style={{ fontFamily: TITLE, fontWeight: 900, fontSize: name, lineHeight: 1.3, textShadow: edge(name), translate: `0 ${(1 - show) * 105}%` }}>{t.label}</div></div>
              <div style={{ overflow: 'hidden' }}><div style={{ fontFamily: `${NUM},${TITLE}`, fontWeight: 700, fontSize: big, lineHeight: 1.15, textShadow: edge(big, '0,0,0', 0.3), translate: `0 ${(1 - c.at(t.ms + 80, 560)) * 105}%` }}>{t.text}</div></div>
            </div>}
            {tag && <div style={{ position: 'absolute', left: foot.x, top: foot.y - lift - u * 3, opacity: (gone - 0.6) * 2.5 }}>
              <div style={{ position: 'absolute', left: -s.hair / 2, width: s.hair, height: lift, background: alpha(ink, 0.8) }} />
              <div style={{ position: 'absolute', right: u * 1.2, top: -u * 1.2, fontFamily: TITLE, fontWeight: 700, fontSize: u * 3.8, lineHeight: 1.2, textShadow: edge(u * 3.8) }}>{t.label}</div>
            </div>}
          </div>
        );
      })}
    </AbsoluteFill>
  );
}
