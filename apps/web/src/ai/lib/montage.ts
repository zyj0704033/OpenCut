/** 素材中可用的一段画面。score 0..1 越大越值得用；still 为图片，可取任意时长 */
export interface Shot { assetId: string; startMs: number; endMs: number; score: number; still: boolean }
export interface MontageCut { assetId: string; sourceStartMs: number; durationMs: number; still: boolean; /** 从音乐里的第几毫秒开始 */ atMs: number }

/** 抽样得到的一帧观感 */
export interface FrameLook { timeMs: number; /** 清晰度，未归一化 */ sharpness: number; /** 曝光正常程度 0..1 */ exposure: number; /** 色彩丰富度 0..1 */ color: number; /** 与上一次抽样的差异 0..1 */ change: number }

/** 从 RGBA 小图量出清晰度、曝光、色彩 */
export function measureFrame(px: Uint8ClampedArray, width: number, height: number): Pick<FrameLook, 'sharpness' | 'exposure' | 'color'> {
  const n = width * height, luma = new Float32Array(n);
  let bad = 0, rg = 0, yb = 0;
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]!, g = px[i * 4 + 1]!, b = px[i * 4 + 2]!, y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    if (y < 14 || y > 246) bad++;
    rg += Math.abs(r - g); yb += Math.abs((r + g) / 2 - b);
  }
  let edge = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) { const i = y * width + x; edge += Math.abs(4 * luma[i]! - luma[i - 1]! - luma[i + 1]! - luma[i - width]! - luma[i + width]!); }
  return { sharpness: edge / n, exposure: Math.max(0, 1 - (bad / n) * 1.4), color: Math.min(1, (rg + yb) / n / 70) };
}

const rank = (values: readonly number[]) => { const sorted = [...values].sort((a, b) => a - b); return (v: number) => (sorted.length < 2 ? 0.5 : sorted.findIndex((x) => x >= v) / (sorted.length - 1)); };
/**
 * 把一段素材切成候选镜头：不跨越画面切换，避开虚焦、过暗过曝和剧烈晃动的部分。
 * looks 为等间隔抽样，cutsMs 为镜头切换点。
 */
export function shotsFrom(assetId: string, looks: readonly FrameLook[], range: { startMs: number; endMs: number }, cutsMs: readonly number[], lengthMs: number): Shot[] {
  if (!looks.length) return [];
  const sharp = rank(looks.map((l) => l.sharpness)), usual = [...looks].map((l) => l.change).sort((a, b) => a - b)[Math.floor(looks.length / 2)]!;
  // 有一点运动最好看：静止略平淡，变化远超平常多半是甩镜头
  const quality = looks.map((l) => 0.4 * sharp(l.sharpness) + 0.25 * l.exposure + 0.15 * l.color + 0.2 * (l.change > Math.max(0.12, usual * 3) ? 0 : Math.min(1, 0.4 + l.change * 8)));
  const edges = [range.startMs, ...cutsMs.filter((c) => c > range.startMs + 200 && c < range.endMs - 200), range.endMs], out: Shot[] = [];
  for (let i = 1; i < edges.length; i++) {
    // 切换点附近留出余量，不闪出别的画面
    const from = edges[i - 1]! + (i > 1 ? 80 : 0), to = edges[i]! - (i < edges.length - 1 ? 80 : 0), size = Math.min(lengthMs, to - from);
    if (size < 300) continue;
    const count = Math.max(1, Math.floor((to - from) / size)), step = (to - from) / count;
    for (let k = 0; k < count; k++) {
      const a = from + k * step, b = a + step, inside = looks.flatMap((l, j) => (l.timeMs >= a && l.timeMs < b ? [quality[j]!] : []));
      const nearest = looks.reduce((best, l, j) => (Math.abs(l.timeMs - (a + b) / 2) < Math.abs(looks[best]!.timeMs - (a + b) / 2) ? j : best), 0);
      out.push({ assetId, startMs: Math.round(a), endMs: Math.round(b), score: inside.length ? inside.reduce((x, y) => x + y, 0) / inside.length : quality[nearest]!, still: false });
    }
  }
  return out;
}

/**
 * 编排卡点混剪。beatsMs 为音乐的拍点；rhythm 为各镜头占几拍。
 * 每段素材先出一次，按原有顺序推进；素材不够时再用同一素材的其他精彩部分，相邻两个镜头尽量不来自同一素材。
 */
export function planMontage(shots: readonly Shot[], beatsMs: readonly number[], rhythm: readonly number[], targetMs: number): MontageCut[] {
  const assets = [...new Set(shots.map((s) => s.assetId))], left = new Map(assets.map((id) => [id, shots.filter((s) => s.assetId === id).sort((a, b) => b.score - a.score)]));
  if (!assets.length || beatsMs.length < 2) return [];
  const cuts: MontageCut[] = [], used = new Map<string, number>();
  let beat = 0, step = 0;
  while (beat < beatsMs.length - 1) {
    const at = beatsMs[beat]!;
    if (at - beatsMs[0]! >= targetMs - 200) break;
    const previous = cuts.at(-1)?.assetId;
    // 用得少的先上，其次按素材顺序；每用一次，同一素材的下一段吸引力下降
    const next = assets.filter((id) => left.get(id)!.length).sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0) || Number(a === previous) - Number(b === previous) || assets.indexOf(a) - assets.indexOf(b));
    const id = next.length > 1 && next[0] === previous ? next[1]! : next[0];
    if (id === undefined) break;
    const pool = left.get(id)!, shot = pool.shift()!, wanted = Math.max(1, rhythm[step % rhythm.length]!);
    // 素材不够长时少占几拍，切点仍在拍上
    let span = Math.min(wanted, beatsMs.length - 1 - beat);
    while (span > 1 && !shot.still && beatsMs[beat + span]! - at > shot.endMs - shot.startMs + 20) span--;
    const durationMs = beatsMs[beat + span]! - at;
    if (!shot.still && durationMs > shot.endMs - shot.startMs + 20) { if ([...left.values()].every((p) => !p.length)) break; continue; }
    const room = shot.still ? 0 : shot.endMs - shot.startMs - durationMs;
    cuts.push({ assetId: id, sourceStartMs: Math.round(shot.startMs + Math.max(0, room) / 2), durationMs, still: shot.still, atMs: at });
    used.set(id, (used.get(id) ?? 0) + 1);
    beat += span; step++;
  }
  return cuts;
}

/**
 * 音乐从哪一小节开始最合适：很多曲子前面是铺垫，短片只取开头会一直等不到高潮。
 * bars 为每小节的响度，window 为成片占几小节；偏好整体有力、且开头略收、随后推起来的一段。
 */
export function pickMusicStart(bars: readonly number[], window: number): number {
  const mean = (a: number, b: number) => { const part = bars.slice(a, Math.max(a + 1, b)); return part.reduce((n, v) => n + v, 0) / part.length; };
  let best = 0, top = -Infinity;
  // 乐句通常四小节一换
  for (let s = 0; s + window <= bars.length; s += 4) { const lead = Math.max(1, Math.round(window / 4)), score = mean(s, s + window) + 0.35 * (mean(s + lead, s + window) - mean(s, s + lead)); if (score > top * 1.03 || top === -Infinity) { top = score; best = s; } }
  return best;
}
