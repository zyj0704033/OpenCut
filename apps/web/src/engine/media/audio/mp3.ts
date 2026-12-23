import { PROTOTYPE, QUAD_A, TABLES } from './mp3-tables.ts';

/**
 * MP3 编码器（MPEG-1 Layer III，48kHz 立体声，固定码率）。
 * 浏览器只提供 AAC 与 Opus 编码，而 MP3 是最通用的音频交付格式。
 * 每帧自成一体（不借用前帧比特），只用长块；按频带掩蔽估计分配量化噪声。
 */
export const MP3_BITRATES = [128, 160, 192, 224, 256, 320] as const;
/** 最接近的可用码率下，一帧的字节数（48kHz 时恰为整数） */
export const mp3FrameBytes = (kbps: number): number => nearestRate(kbps) * 3;
const nearestRate = (kbps: number): number => MP3_BITRATES.reduce((a, b) => (Math.abs(b - kbps) < Math.abs(a - kbps) ? b : a));
const FRAME = 1152, GRANULE = 576, SIDE_BITS = 256, HEADER_BITS = 32;
/** 滤波器组带来的固有延迟（采样），写入文件头供播放器扣除 */
const ENCODER_DELAY = 528;
const BANDS = [0, 4, 8, 12, 16, 20, 24, 30, 36, 42, 50, 60, 72, 88, 106, 128, 156, 190, 230, 276, 330, 384, 576];
const PRETAB = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 3, 2];
const SLEN1 = [0, 0, 0, 0, 3, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4], SLEN2 = [0, 1, 2, 3, 0, 1, 2, 3, 1, 2, 3, 1, 2, 3, 2, 3];
const INDEX: Record<number, number> = { 128: 9, 160: 10, 192: 11, 224: 12, 256: 13, 320: 14 };

// ---------- 时域 → 频域 ----------

const COS = Float64Array.from({ length: 32 * 64 }, (_, i) => Math.cos((((i >> 6) * 2 + 1) * ((i & 63) - 16) * Math.PI) / 64));
const WINDOW = Float64Array.from({ length: 512 }, (_, n) => PROTOTYPE[n <= 256 ? n : 512 - n]! / 65536 / 32 * (n & 64 ? -1 : 1));
const MDCT = Float64Array.from({ length: 18 * 36 }, (_, i) => { const k = Math.floor(i / 36), n = i % 36; return (Math.sin((Math.PI / 36) * (n + 0.5)) * Math.cos((Math.PI / 72) * (2 * n + 19) * (2 * k + 1))) / 9; });
const ALIAS = [-0.6, -0.535, -0.33, -0.185, -0.095, -0.041, -0.0142, -0.0037].map((c) => [1 / Math.sqrt(1 + c * c), c / Math.sqrt(1 + c * c)] as const);

class Analyzer {
  private readonly history = new Float64Array(512 + GRANULE);
  private previous = new Float64Array(GRANULE);
  /** 576 个采样 → 576 条谱线 */
  run(input: Float32Array, at: number): Float64Array {
    const { history } = this, bands = new Float64Array(GRANULE), folded = new Float64Array(64), out = new Float64Array(GRANULE);
    history.copyWithin(0, GRANULE);
    for (let i = 0; i < GRANULE; i++) history[512 + i] = input[at + i] ?? 0;
    for (let t = 0; t < 18; t++) {
      const newest = 512 + t * 32 + 31;
      for (let i = 0; i < 64; i++) { let s = 0; for (let j = i; j < 512; j += 64) s += WINDOW[j]! * history[newest - j]!; folded[i] = s; }
      for (let k = 0; k < 32; k++) { let s = 0; for (let i = 0; i < 64; i++) s += COS[k * 64 + i]! * folded[i]!; bands[k * 18 + t] = k & t & 1 ? -s : s; }
    }
    for (let b = 0; b < 32; b++) for (let k = 0; k < 18; k++) {
      let s = 0;
      for (let n = 0; n < 18; n++) s += MDCT[k * 36 + n]! * this.previous[b * 18 + n]! + MDCT[k * 36 + 18 + n]! * bands[b * 18 + n]!;
      out[b * 18 + k] = s;
    }
    for (let b = 18; b < GRANULE; b += 18) for (let i = 0; i < 8; i++) { const [cs, ca] = ALIAS[i]!, u = out[b - 1 - i]!, d = out[b + i]!; out[b - 1 - i] = u * cs + d * ca; out[b + i] = d * cs - u * ca; }
    this.previous = bands;
    return out;
  }
}

// ---------- 量化与比特分配 ----------

class Bits {
  readonly data: Uint8Array<ArrayBuffer>; position = 0;
  constructor(size: number) { this.data = new Uint8Array(size); }
  put(value: number, n: number): void { for (let i = n - 1; i >= 0; i--) { if ((value >>> i) & 1) this.data[this.position >> 3]! |= 128 >> (this.position & 7); this.position++; } }
}
interface Region { table: number; from: number; to: number }
interface Coded { q: Int32Array; bigPairs: number; quads: number; regions: Region[]; split: [number, number]; bits: number; countTable: 0 | 1 }

/** 在一段系数上最省的码表与比特数 */
function pickTable(q: Int32Array, from: number, to: number): { table: number; bits: number } {
  let max = 0;
  for (let i = from; i < to; i++) if (q[i]! > max) max = q[i]!;
  if (!max) return { table: 0, bits: 0 };
  let best = { table: 0, bits: Infinity };
  const candidates = max === 1 ? [1] : max === 2 ? [2, 3] : max === 3 ? [5, 6] : max <= 5 ? [7, 8, 9] : max <= 7 ? [10, 11, 12] : max <= 15 ? [13, 15] : [TABLES.findIndex((t, i) => i >= 16 && i < 24 && 15 + 2 ** t!.linbits - 1 >= max), TABLES.findIndex((t, i) => i >= 24 && 15 + 2 ** t!.linbits - 1 >= max)];
  for (const id of candidates) {
    const t = TABLES[id];
    if (!t) continue;
    let bits = 0;
    for (let i = from; i < to; i += 2) {
      const a = q[i]!, b = q[i + 1]!, x = a > 15 ? 15 : a, y = b > 15 ? 15 : b;
      bits += t.length[x * t.size + y]! + (a ? 1 : 0) + (b ? 1 : 0);
      if (t.linbits) bits += (a > 14 ? t.linbits : 0) + (b > 14 ? t.linbits : 0);
    }
    if (bits < best.bits) best = { table: id, bits };
  }
  return best;
}
function code(q: Int32Array): Coded {
  let end = GRANULE;
  while (end > 1 && !q[end - 1] && !q[end - 2]) end -= 2;
  let big = end;
  while (big >= 4 && q[big - 1]! <= 1 && q[big - 2]! <= 1 && q[big - 3]! <= 1 && q[big - 4]! <= 1) big -= 4;
  const quads = (end - big) / 4;
  let a = 0, b = 0;
  for (let i = big; i < end; i += 4) { const v = q[i]! * 8 + q[i + 1]! * 4 + q[i + 2]! * 2 + q[i + 3]!, ones = q[i]! + q[i + 1]! + q[i + 2]! + q[i + 3]!; a += QUAD_A[v]![0] + ones; b += 4 + ones; }
  // 三个区域大致按 1/3、2/3 处的频带边界切开
  let bands = 0;
  while (bands < 22 && BANDS[bands]! < big) bands++;
  let first = Math.min(15, Math.max(0, Math.floor(bands / 3) - 1)), second = Math.min(7, Math.max(0, Math.floor(bands / 3) - 1));
  if (first + second + 2 > 22) second = 20 - first;
  const cut1 = Math.min(big, BANDS[first + 1]!), cut2 = Math.min(big, BANDS[first + second + 2]!);
  const regions = ([[0, cut1], [cut1, cut2], [cut2, big]] as const).map(([from, to]) => ({ from, to, ...pickTable(q, from, to) }));
  return { q, bigPairs: big / 2, quads, regions, split: [first, second], countTable: b < a ? 1 : 0, bits: regions.reduce((n, r) => n + r.bits, 0) + Math.min(a, b) };
}

interface Granule { coded: Coded; gain: number; scale: Uint8Array; compress: number; preflag: number; coarse: number; scaleBits: number; signs: Float64Array }
/** 耳朵在各频率的灵敏度下限（谱线能量） */
const QUIET = Array.from({ length: 22 }, (_, b) => { const khz = ((BANDS[b]! + BANDS[b + 1]!) / 2 / GRANULE) * 24, db = 3.64 * khz ** -0.8 - 6.5 * Math.exp(-0.6 * (khz - 3.3) ** 2) + 0.001 * khz ** 4; return 10 ** ((Math.min(db, 60) - 100) / 10); });

/** 每个频带可容忍的噪声：自身能量按频率打折，再考虑相邻频带的掩蔽 */
function tolerances(x: Float64Array): Float64Array {
  const energy = new Float64Array(22), out = new Float64Array(22);
  for (let b = 0; b < 22; b++) { let s = 0; for (let i = BANDS[b]!; i < BANDS[b + 1]!; i++) s += x[i]! ** 2; energy[b] = s / (BANDS[b + 1]! - BANDS[b]!); }
  for (let b = 0; b < 22; b++) out[b] = Math.max(energy[b]! * 10 ** (-(b < 12 ? 22 : b < 17 ? 17 : 12) / 10), (energy[b - 1] ?? 0) * 10 ** -3, (energy[b + 1] ?? 0) * 10 ** -4, QUIET[b]!);
  return out;
}
/** 尺度因子两段的位宽选择；装不下返回 null */
function scaleLayout(scale: Uint8Array): { compress: number; bits: number; preflag: number } | null {
  let preflag = 1;
  for (let b = 11; b < 21; b++) if (scale[b]! < PRETAB[b]!) preflag = 0;
  let low = 0, high = 0;
  for (let b = 0; b < 11; b++) low = Math.max(low, scale[b]!);
  for (let b = 11; b < 21; b++) high = Math.max(high, scale[b]! - preflag * PRETAB[b]!);
  let best: { compress: number; bits: number; preflag: number } | null = null;
  for (let c = 0; c < 16; c++) { const bits = SLEN1[c]! * 11 + SLEN2[c]! * 10; if (low < 1 << SLEN1[c]! && high < 1 << SLEN2[c]! && (!best || bits < best.bits)) best = { compress: c, bits, preflag }; }
  return best;
}
function quantize(x: Float64Array, budget: number): Granule {
  const power = new Float64Array(GRANULE), allowed = tolerances(x), scale = new Uint8Array(22), coarse = 0;
  let peak = 0;
  for (let i = 0; i < GRANULE; i++) { const a = Math.abs(x[i]!); power[i] = a ** 0.75; if (a > peak) peak = a; }
  const empty: Granule = { coded: code(new Int32Array(GRANULE)), gain: 210, scale, compress: 0, preflag: 0, coarse, scaleBits: 0, signs: x };
  if (peak < 1e-7) return empty;
  const attempt = (gain: number): Coded | null => {
    const q = new Int32Array(GRANULE), base = 2 ** ((-3 / 16) * (gain - 210));
    for (let b = 0; b < 22; b++) { const k = base * 2 ** ((3 / 8) * scale[b]!); for (let i = BANDS[b]!; i < BANDS[b + 1]!; i++) { const v = (power[i]! * k + 0.4054) | 0; if (v > 8191 + 15) return null; q[i] = v; } }
    return code(q);
  };
  let best: Granule | null = null, bestScore = Infinity, last = -1;
  for (let round = 0; round < 12; round++) {
    const layout = scaleLayout(scale);
    if (!layout || layout.bits > budget) break;
    // 二分出放得下的最小步长
    let lo = 0, hi = 255, coded: Coded | null = null;
    // 后几轮的结果就在上一轮附近
    if (last >= 0) { const near = attempt(Math.min(255, last + 6)); lo = Math.max(0, last - 1); if (near && near.bits + layout.bits <= budget) { hi = Math.min(255, last + 6); coded = near; } }
    while (lo < hi) { const mid = (lo + hi) >> 1, c = attempt(mid); if (c && c.bits + layout.bits <= budget) { hi = mid; coded = c; } else lo = mid + 1; }
    coded = attempt(lo) ?? coded;
    if (!coded || coded.bits + layout.bits > budget) break;
    last = lo;
    let score = 0, over = 0;
    const loud = new Uint8Array(22);
    for (let b = 0; b < 22; b++) {
      const step = 2 ** ((lo - 210) / 4 - scale[b]! / 2);
      let noise = 0;
      for (let i = BANDS[b]!; i < BANDS[b + 1]!; i++) { const v = coded.q[i]!; noise += (Math.abs(x[i]!) - v * Math.cbrt(v) * step) ** 2; }
      const ratio = noise / (BANDS[b + 1]! - BANDS[b]!) / allowed[b]!;
      if (ratio > 1) { over++; score += Math.log(ratio); if (b < 21) loud[b] = 1; }
    }
    if (score < bestScore) { bestScore = score; best = { coded, gain: lo, scale: scale.slice(), ...layout, coarse, scaleBits: layout.bits, signs: x }; }
    if (!over) break;
    let raised = 0;
    for (let b = 0; b < 21; b++) if (loud[b] && scale[b]! < (b < 11 ? 15 : 7)) { scale[b]!++; raised++; }
    if (!raised || raised === 21) break;
  }
  return best ?? empty;
}

function writeGranule(out: Bits, g: Granule): void {
  for (let b = 0; b < 21; b++) out.put(g.scale[b]! - (b >= 11 ? g.preflag * PRETAB[b]! : 0), b < 11 ? SLEN1[g.compress]! : SLEN2[g.compress]!);
  const { q, regions, bigPairs, quads, countTable } = g.coded, sign = (i: number) => { if (q[i]) out.put(g.signs[i]! < 0 ? 1 : 0, 1); };
  for (const r of regions) {
    const t = TABLES[r.table];
    if (!t) continue;
    for (let i = r.from; i < r.to; i += 2) {
      const a = q[i]!, b = q[i + 1]!, k = Math.min(15, a) * t.size + Math.min(15, b);
      out.put(t.code[k]!, t.length[k]!);
      if (t.linbits && a > 14) out.put(a - 15, t.linbits);
      sign(i);
      if (t.linbits && b > 14) out.put(b - 15, t.linbits);
      sign(i + 1);
    }
  }
  for (let k = 0, i = bigPairs * 2; k < quads; k++, i += 4) {
    const v = q[i]! * 8 + q[i + 1]! * 4 + q[i + 2]! * 2 + q[i + 3]!;
    if (countTable) out.put(15 - v, 4); else out.put(QUAD_A[v]![1], QUAD_A[v]![0]);
    for (let j = 0; j < 4; j++) sign(i + j);
  }
}

export class Mp3Encoder {
  private readonly bytes: number; private readonly index: number;
  private readonly analyzers = [new Analyzer(), new Analyzer()] as const;
  private pending: [Float32Array, Float32Array] = [new Float32Array(0), new Float32Array(0)];
  private frames = 0;
  constructor(kbps: number) { const rate = nearestRate(kbps); this.index = INDEX[rate]!; this.bytes = rate * 3; }

  private header(joint: number): number[] { return [0xff, 0xfb, (this.index << 4) | (1 << 2), (joint ? 1 : 0) << 6 | (joint << 4) | 4]; }
  /** 送入任意长度的声音，返回已完成的帧 */
  encode(left: Float32Array, right: Float32Array): Uint8Array<ArrayBuffer> {
    this.pending = [left, right].map((x, c) => { const old = this.pending[c as 0 | 1], next = new Float32Array(old.length + x.length); next.set(old); next.set(x, old.length); return next; }) as [Float32Array, Float32Array];
    const count = Math.floor(this.pending[0].length / FRAME), out = new Uint8Array(count * this.bytes);
    for (let i = 0; i < count; i++) out.set(this.frame(i * FRAME), i * this.bytes);
    this.pending = [this.pending[0].slice(count * FRAME), this.pending[1].slice(count * FRAME)];
    return out;
  }
  private frame(at: number): Uint8Array<ArrayBuffer> {
    const spectra = [0, 1].map((g) => this.analyzers.map((a, c) => a.run(this.pending[c as 0 | 1], at + g * GRANULE))) as [[Float64Array, Float64Array], [Float64Array, Float64Array]];
    let sum = 0, difference = 0;
    for (const [l, r] of spectra) for (let i = 0; i < GRANULE; i++) { sum += (l[i]! + r[i]!) ** 2; difference += (l[i]! - r[i]!) ** 2; }
    // 左右声道接近时改存和与差，同样码率下更清晰
    const joint = Math.min(sum, difference) < 0.25 * Math.max(sum, difference) ? 2 : 0;
    if (joint) for (const [l, r] of spectra) for (let i = 0; i < GRANULE; i++) { const a = l[i]!, b = r[i]!; l[i] = (a + b) * Math.SQRT1_2; r[i] = (a - b) * Math.SQRT1_2; }
    const list = spectra.flat(), weight = list.map((x) => { const t = tolerances(x); let s = 1; for (let b = 0; b < 22; b++) { let e = 0; for (let i = BANDS[b]!; i < BANDS[b + 1]!; i++) e += x[i]! ** 2; s += (BANDS[b + 1]! - BANDS[b]!) * Math.log2(1 + Math.sqrt(e / (BANDS[b + 1]! - BANDS[b]!) / t[b]!)); } return s; });
    let left = this.bytes * 8 - HEADER_BITS - SIDE_BITS;
    const granules = list.map((x, i) => { const rest = weight.slice(i).reduce((a, b) => a + b, 0), g = quantize(x, Math.min(4095, Math.floor(i === 3 ? left : (left * weight[i]!) / rest))); left -= g.coded.bits + g.scaleBits; return g; });
    const out = new Bits(this.bytes);
    for (const b of this.header(joint)) out.put(b, 8);
    out.put(0, 9 + 3 + 8);
    for (const g of granules) {
      const { coded } = g;
      out.put(coded.bits + g.scaleBits, 12); out.put(coded.bigPairs, 9); out.put(g.gain, 8); out.put(g.compress, 4); out.put(0, 1);
      for (const r of coded.regions) out.put(r.table, 5);
      out.put(coded.split[0], 4); out.put(coded.split[1], 3); out.put(g.preflag, 1); out.put(g.coarse, 1); out.put(coded.countTable, 1);
    }
    for (const g of granules) writeGranule(out, g);
    this.frames++;
    return out.data;
  }
  /** 补齐最后一帧并排空滤波器 */
  finish(): Uint8Array<ArrayBuffer> {
    const n = FRAME * Math.ceil((this.pending[0].length + ENCODER_DELAY + 529) / FRAME) - this.pending[0].length;
    return this.encode(new Float32Array(n), new Float32Array(n));
  }
  /** 文件开头的信息帧：总帧数与首尾应扣除的采样数，使播放时长与声音位置精确。先占位、结束时改写 */
  info(samples: number, totalBytes: number): Uint8Array<ArrayBuffer> {
    const d = new Uint8Array(this.bytes), v = new DataView(d.buffer), text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) d[at + i] = s.charCodeAt(i); };
    d.set(this.header(0));
    text(36, 'Info'); v.setUint32(40, 15); v.setUint32(44, this.frames); v.setUint32(48, totalBytes);
    for (let i = 0; i < 100; i++) d[52 + i] = Math.floor((i * 256) / 100);
    const padding = Math.max(0, Math.min(4095, this.frames * FRAME - samples - ENCODER_DELAY));
    text(156, 'LAME3.100');
    d[156 + 21] = ENCODER_DELAY >> 4; d[156 + 22] = ((ENCODER_DELAY & 15) << 4) | (padding >> 8); d[156 + 23] = padding & 255;
    return d;
  }
}
