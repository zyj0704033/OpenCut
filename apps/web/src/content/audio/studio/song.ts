import { Bus, SR, chorus, compress, db, fadeEnds, gainAll, highpass, limit, loudness, lowpass, pingpong, reverb, rng, saturate, seedOf, type Buf } from './dsp.ts';
import { drum } from './drums.ts';
import { instruments, type InstrumentName } from './instruments.ts';

/** 声部怎样把和弦或旋律变成音符 */
export interface Part {
  inst: InstrumentName;
  /** pad 铺和弦；comp 按节奏弹整个和弦；strum 扫弦；arp 分解和弦；bass 低音；mel 旋律 */
  play: 'pad' | 'comp' | 'strum' | 'arp' | 'bass' | 'mel';
  /** 每格一个十六分音符。comp/strum：x 重音 o 弱音 - 延续 . 停；arp：0-9 为和弦音序号；bass：0 根音 5 五音 8 高八度 3 三音，- 延续 . 停 */
  pat?: string;
  /** 旋律名，缺省用段落指定的 */
  mel?: string;
  oct?: number; vol: number; pan?: number; rev?: number; dly?: number; duck?: number; chorus?: number; low?: number; high?: number; drive?: number;
  /** 音符时值占格子的比例 */
  gate?: number; legato?: boolean;
}
export interface Section { bars: number; ch: string; mel?: string; parts: string; drums?: string; /** 段落整体力度 */ level?: number; /** 末尾加过门 */ fill?: boolean; crash?: boolean; transpose?: number }
export interface Song {
  id: string; bpm: number; key: number; mode: 'major' | 'minor' | 'dorian'; swing?: number; /** 每小节十六分音符数，缺省 16；3/4 为 12 */ steps?: number;
  chords: Record<string, string>; melodies?: Record<string, string>; parts: Record<string, Part>;
  /** 鼓组：名字 → {鼓: 十六分格子，数字 1-9 为力度，x 为 8} */
  drums?: Record<string, Record<string, string>>;
  form: Section[]; tail?: number; reverb?: { time: number; damp?: number; size?: number; pre?: number }; delay?: [sixteenths: number, feedback: number];
  drumVol?: number; drumRev?: number; vinyl?: number; tape?: number; lufs?: number; /** 主总线高频 */ dark?: number;
}

const MODES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10] };
const MAJOR = MODES.major;
const QUALITY: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], '9': [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14],
  sus2: [0, 2, 7], sus4: [0, 5, 7], '7sus4': [0, 5, 7, 10], dim: [0, 3, 6], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], '5': [0, 7], aug: [0, 4, 8], '13': [0, 4, 10, 14, 21], '7b9': [0, 4, 7, 10, 13],
};
interface Chord { root: number; bass: number; tones: number[] }
/** 「b6maj7/3」：以大调音级写根音，可带转位低音 */
function parseChord(text: string): Chord {
  const [head, slash] = text.split('/'), degree = (s: string): [number, string] => { const m = /^([b#]?)([1-7])(.*)$/.exec(s); if (!m) throw new Error(`和弦写法有误 ${text}`); return [MAJOR[Number(m[2]) - 1]! + (m[1] === 'b' ? -1 : m[1] === '#' ? 1 : 0), m[3]!]; };
  const [root, q] = degree(head!), tones = QUALITY[q]; if (!tones) throw new Error(`未知和弦 ${text}`);
  return { root, bass: slash ? degree(slash)[0] : root, tones };
}
/** 每小节一个和弦，「1+5」表示半小节一换 */
interface Slot { chord: Chord; from: number; to: number }
function chordTimeline(text: string, bars: number, steps: number): Slot[] {
  const cells = text.trim().split(/\s+/), out: Slot[] = [];
  for (let b = 0; b < bars; b++) { const parts = cells[b % cells.length]!.split('+'); parts.forEach((c, i) => out.push({ chord: parseChord(c), from: b * steps + (i * steps) / parts.length, to: b * steps + ((i + 1) * steps) / parts.length })); }
  return out;
}
/** 旋律：音级（可带 b # ' ,）:十六分时值，r 休止，| 仅供阅读 */
export function parseMelody(text: string, scale: readonly number[]): { step: number; len: number; semi: number | null }[] {
  let at = 0;
  return text.replace(/\|/g, ' ').trim().split(/\s+/).map((tok) => {
    const m = /^(r|[b#]?[1-7][',]*)(?::(\d+))?$/.exec(tok); if (!m) throw new Error(`旋律写法有误 ${tok}`);
    const len = Number(m[2] ?? 2), step = at; at += len;
    if (m[1] === 'r') return { step, len, semi: null };
    const d = /^([b#]?)([1-7])([',]*)$/.exec(m[1]!)!;
    return { step, len, semi: scale[Number(d[2]) - 1]! + (d[1] === 'b' ? -1 : d[1] === '#' ? 1 : 0) + [...d[3]!].reduce((n, c) => n + (c === "'" ? 12 : -12), 0) };
  });
}
/** 选离上一个和弦最近的排列，和声连接平滑 */
function voice(chord: Chord, key: number, centre: number, previous: number[] | null): number[] {
  const pcs = chord.tones.map((t) => (key + chord.root + t) % 12); let best: number[] = [], cost = Infinity;
  for (let inv = 0; inv < pcs.length; inv++) for (const base of [-12, 0, 12]) {
    const notes: number[] = []; let last = -1;
    for (let k = 0; k < pcs.length; k++) { let n = pcs[(inv + k) % pcs.length]! + Math.floor(centre / 12) * 12 + base - 12; while (n <= last) n += 12; notes.push(n); last = n; }
    const mid = notes.reduce((a, b) => a + b, 0) / notes.length;
    const c = Math.abs(mid - centre) * 1.1 + (previous ? notes.reduce((s, n) => s + Math.min(...previous.map((p) => Math.abs(p - n))), 0) : 0) + (notes[notes.length - 1]! - notes[0]! > 16 ? 6 : 0);
    if (c < cost) { cost = c; best = notes; }
  }
  return best;
}
const vel = (c: string) => (c === 'x' ? 0.85 : c === 'o' ? 0.55 : c === 'X' ? 1 : Number(c) / 9);

export interface Rendered { bus: Bus; durationMs: number; bpm: number; lufs: number }

export function renderSong(song: Song): Rendered {
  const steps = song.steps ?? 16, stepS = 60 / song.bpm / 4, swing = song.swing ?? 0, scale = MODES[song.mode], random = rng(seedOf(song.id));
  const bars = song.form.reduce((n, s) => n + s.bars, 0), tail = song.tail ?? 2.5, total = Math.ceil((bars * steps * stepS + tail) * SR);
  const time = (step: number) => { const whole = Math.floor(step); return (step + (whole % 2 === 1 ? swing : 0)) * stepS; };
  const dry = new Bus(total), wet = new Bus(total), echo = new Bus(total), kicks: number[] = [], queue: { bus: Bus; part: Part }[] = [];
  const human = (amount: number) => (random() - 0.5) * amount;

  for (const [name, part] of Object.entries(song.parts)) {
    const bus = new Bus(total), inst = instruments[part.inst], cache = new Map<string, Buf>(); let seed = seedOf(song.id + name), used = false;
    const play = (midi: number, step: number, len: number, v: number, o: { from?: number; delay?: number; pan?: number } = {}) => {
      used = true;
      const start = time(step) + (o.delay ?? 0), dur = Math.max(0.03, time(step + len) - time(step)) * (part.gate ?? 0.96), loud = Math.round(Math.min(1, Math.max(0.12, v)) * 12) / 12;
      const key = `${midi}|${dur.toFixed(3)}|${loud}|${o.from ?? ''}|${seed++ % 3}`; let b = cache.get(key);
      if (!b) { b = inst({ midi, dur, vel: loud, seed: seedOf(key + name), ...(o.from !== undefined ? { from: o.from } : {}) }); cache.set(key, b); }
      // 高低音左右铺开，听感更宽
      bus.add(b, Math.max(0, Math.round((start + human(0.007)) * SR)), 1, Math.max(-1, Math.min(1, (part.pan ?? 0) + (o.pan ?? 0))));
    };
    let bar = 0, previous: number[] | null = null;
    for (const s of song.form) {
      const on = s.parts === '*' || s.parts.split(/\s+/).includes(name), origin = bar * steps, key = song.key + (s.transpose ?? 0), oct = (part.oct ?? 0) * 12, level = s.level ?? 1;
      bar += s.bars;
      if (!on) continue;
      const slots = chordTimeline(song.chords[s.ch]!, s.bars, steps), chordAt = (st: number) => slots.find((x) => st >= x.from && st < x.to)!;
      if (part.play === 'mel') {
        const text = song.melodies?.[part.mel ?? s.mel ?? '']; if (!text) continue;
        const notes = parseMelody(text, scale), length = notes.reduce((n, x) => Math.max(n, x.step + x.len), 0);
        if (length % steps) throw new Error(`${song.id} 的旋律 ${part.mel ?? s.mel} 不是整小节：${length}/${steps}`);
        let last: number | undefined, lastEnd = -1;
        for (let rep = 0; rep * length < s.bars * steps; rep++) for (const n of notes) {
          const st = rep * length + n.step; if (n.semi === null || st >= s.bars * steps) continue;
          const midi = key + 12 + n.semi + oct, strong = st % steps === 0 ? 0.12 : st % 4 === 0 ? 0.05 : 0;
          play(midi, origin + st, Math.min(n.len, s.bars * steps - st), (0.68 + strong + human(0.1)) * level, part.legato && last !== undefined && lastEnd === st ? { from: last } : {});
          last = midi; lastEnd = st + n.len;
        }
        continue;
      }
      if (part.play === 'bass') {
        const pat = part.pat ?? '0' + '-'.repeat(steps - 1);
        for (let st = 0; st < s.bars * steps; st++) {
          const c = pat[st % pat.length]!; if (c === '-' || c === '.') continue;
          let len = 1; while (st + len < s.bars * steps && pat[(st + len) % pat.length] === '-' && chordAt(st + len) === chordAt(st)) len++;
          const { chord } = chordAt(st), low = (key + chord.bass) % 12, base = low + (low < 4 ? 36 : 24) + oct, third = chord.tones.find((t) => t === 3 || t === 4) ?? 5;
          const next = chordAt(Math.min(s.bars * steps - 1, st + len)).chord, note = c === '5' ? base + 7 : c === '8' ? base + 12 : c === '3' ? base + third : c === '7' ? base + 10 : c === '6' ? base + 9 : c === 'n' ? (key + next.bass) % 12 + ((key + next.bass) % 12 < 4 ? 36 : 24) + oct - 1 : base;
          play(note, origin + st, len, (0.8 + (st % 4 === 0 ? 0.08 : 0) + human(0.08)) * level);
        }
        continue;
      }
      for (const slot of slots) {
        const notes: number[] = voice(slot.chord, key, 60 + oct, previous); previous = notes;
        if (part.play === 'pad') { notes.forEach((m, i) => play(m, origin + slot.from, slot.to - slot.from, 0.7 * level, { pan: (i / Math.max(1, notes.length - 1) - 0.5) * 0.5 })); continue; }
        const pat = part.pat!, ladder = [...notes, ...notes.map((n) => n + 12), ...notes.map((n) => n + 24)];
        for (let st = slot.from; st < slot.to; st++) {
          const c = pat[st % pat.length]!; if (c === '-' || c === '.') continue;
          let len = 1; while (st + len < slot.to && pat[(st + len) % pat.length] === '-') len++;
          if (part.play === 'arp') { const k = parseInt(c, 16); play(ladder[Math.min(k, ladder.length - 1)]!, origin + st, len, (0.62 + (st % 4 === 0 ? 0.14 : 0) + human(0.12)) * level, { pan: ((k % 5) / 4 - 0.5) * 0.5 }); continue; }
          const strings = part.play === 'strum' ? [slot.chord.bass + key + (((slot.chord.bass + key) % 12) < 4 ? -12 : -24), ...notes] : notes, up = part.play === 'strum' && c === 'o' && st % 4 !== 0;
          const list = part.play === 'strum' ? (up ? notes.slice().reverse() : part.inst === 'uke' ? notes : strings) : strings;
          list.forEach((m, i) => play(m, origin + st, len, (vel(c) + human(0.07)) * level * (part.play === 'strum' ? 0.75 : 0.85), { delay: part.play === 'strum' ? i * 0.011 : i * 0.002, pan: (i / Math.max(1, list.length - 1) - 0.5) * 0.35 }));
        }
      }
    }
    if (!used) continue;
    if (part.low) bus.each((b) => highpass(b, part.low!));
    if (part.high) bus.each((b) => lowpass(b, part.high!));
    if (part.drive) bus.each((b) => saturate(b, part.drive!));
    if (part.chorus) chorus(bus, 0.0028, 0.5, part.chorus);
    // 先统一各声部响度，vol 才有可比性
    const l = loudness(bus), g = db(-20 - l + part.vol); gainAll(bus, Number.isFinite(g) ? Math.min(g, 60) : 0);
    queue.push({ bus, part });
  }

  // 鼓
  const drums = new Bus(total); let bar = 0;
  for (const s of song.form) {
    const kit = s.drums ? song.drums?.[s.drums] : undefined, origin = bar * steps; bar += s.bars;
    if (s.crash && song.drums) drums.add(drum('crash'), Math.round(time(origin) * SR), 0.42, 0.25);
    if (!kit) continue;
    for (const [name, pat] of Object.entries(kit)) {
      const sound = drum(name), isKick = /^(kick|nesKick)/.test(name), pan = ({ hat: 0.18, hatOpen: 0.2, ride: 0.3, shaker: -0.35, tamb: 0.4, conga: -0.3, congaLow: -0.2, tomHi: -0.25, tomLow: 0.25, block: 0.35, blockLow: 0.2, rim: -0.15 } as Record<string, number>)[name] ?? 0;
      for (let st = 0; st < s.bars * steps; st++) {
        const c = pat[st % pat.length]!; if (c === '.' || c === '-') continue;
        if (s.fill && st >= (s.bars - 1) * steps + steps / 2 && !isKick && !/hat|shaker/.test(name)) continue;
        const at = time(origin + st) + human(isKick ? 0.002 : 0.006), v = (c === 'x' ? 0.88 : Number(c) / 9) * (s.level ?? 1) * (1 + human(0.12));
        drums.add(sound, Math.max(0, Math.round(at * SR)), v, pan); if (isKick && v > 0.4) kicks.push(at);
      }
    }
    if (s.fill) { const f = origin + (s.bars - 1) * steps + steps / 2, main = ['snareLofi', 'nesSnare', 'snareBig', 'snare', 'clap'].find((n) => kit[n]) ?? 'snare'; for (let i = 0; i < steps / 2; i++) if (i % 2 === 0 || i > steps / 4) drums.add(drum(main === 'snare' && i >= steps / 4 ? (i % 2 ? 'tomLow' : 'tomHi') : main), Math.round(time(f + i) * SR), 0.35 + (i / steps) * 0.9, (i / steps - 0.25) * 0.8); }
  }
  const drumLevel = loudness(drums);
  if (Number.isFinite(drumLevel) && drumLevel > -60) { gainAll(drums, db(-17 - drumLevel + (song.drumVol ?? 0))); compress(drums, -12, 2.5, 0.012, 0.12, 1.5); dry.mix(drums, 1); wet.mix(drums, song.drumRev ?? 0.06); }

  // 侧链：底鼓落下时让位
  const duck = new Float32Array(total).fill(0); for (const k of kicks) { const a = Math.round(k * SR); for (let i = 0; i < 0.32 * SR && a + i < total; i++) { const t = i / SR, v = Math.min(1, t / 0.004) * Math.exp(-t / 0.09); if (v > duck[a + i]!) duck[a + i] = v; } }
  for (const { bus, part } of queue) {
    if (part.duck) for (let i = 0; i < total; i++) { const g = 1 - part.duck * duck[i]!; bus.l[i]! *= g; bus.r[i]! *= g; }
    dry.mix(bus, 1); if (part.rev) wet.mix(bus, part.rev); if (part.dly) echo.mix(bus, part.dly);
  }
  if (song.delay) { const e = pingpong(echo, song.delay[0] * stepS, song.delay[1]); dry.mix(e, 1); wet.mix(e, 0.25); }
  dry.mix(reverb(wet, song.reverb ?? { time: 1.6 }), 1);
  if (song.vinyl) { const r = rng(77); let hum = 0; for (let i = 0; i < total; i++) { hum += (r() * 2 - 1 - hum) * 0.05; const n = hum * 0.022 + (r() > 0.99985 ? (r() - 0.5) * 0.5 : 0); dry.l[i]! += n * song.vinyl; dry.r[i]! += n * song.vinyl * 0.9; } }
  if (song.dark) dry.each((b) => lowpass(b, song.dark!));
  dry.each((b) => highpass(b, 28));
  // 母带：轻压缩、可选磁带饱和、响度归一、限幅
  gainAll(dry, db(-18 - loudness(dry))); compress(dry, -14, 1.8, 0.02, 0.2);
  if (song.tape) dry.each((b) => saturate(b, song.tape!));
  const target = song.lufs ?? -14;
  for (let k = 0; k < 2; k++) { gainAll(dry, db(target - loudness(dry))); limit(dry, db(-1.4)); }
  fadeEnds(dry, 0.002, Math.min(1.6, tail * 0.7));
  return { bus: dry, durationMs: Math.round((total / SR) * 1000), bpm: song.bpm, lufs: loudness(dry) };
}
