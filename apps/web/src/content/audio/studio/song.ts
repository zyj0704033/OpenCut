import { Bus, SR, chorus, compress, db, fadeEnds, gainAll, highpass, limit, loudness, lowpass, pingpong, reverb, rng, saturate, seedOf, type Buf } from './dsp.ts';
import { drum, strike } from './drums.ts';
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
  /** 旋律的和声：在主旋律下方叠一个和弦音 */
  under?: boolean;
  /** 长音的呼吸感：每个和弦内先渐强再回落，0..1 */
  swell?: number;
  /** 比节拍晚多少秒进来，松弛的风格用 */
  late?: number;
}
export interface Section {
  bars: number; ch: string; mel?: string; parts: string; drums?: string;
  /** 段落力度，[起, 止] 为渐强或渐弱 */ level?: number | readonly [number, number];
  /** 末尾加过门；false 连小过门也不要 */ fill?: boolean; crash?: boolean; transpose?: number;
  /** 本段改用的节奏型：声部名 → pat */ pats?: Record<string, string>;
  /** 最后一小节用反向镲和上升噪声推向下一段 */ lift?: boolean;
  /** 最后几格除旋律外全部停住，给下一段让出落点 */ cut?: number;
  /** 收尾：所有声部合奏一次这个和弦，自然延留 */ end?: string;
}
export interface Song {
  id: string; bpm: number; key: number; mode: 'major' | 'minor' | 'dorian'; swing?: number; /** 每小节十六分音符数，缺省 16；3/4 为 12 */ steps?: number;
  chords: Record<string, string>; melodies?: Record<string, string>; parts: Record<string, Part>;
  /** 鼓组：名字 → {鼓: 十六分格子，数字 1-9 为力度，x 为 8，r 为两个三十二分音符，t 为跨两格的三连音} */
  drums?: Record<string, Record<string, string>>;
  form: Section[]; tail?: number; reverb?: { time: number; damp?: number; size?: number; pre?: number }; delay?: [sixteenths: number, feedback: number];
  drumVol?: number; drumRev?: number; vinyl?: number; tape?: number; lufs?: number; /** 主总线高频 */ dark?: number;
}

export const MODES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10] };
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
export const chordTones = (text: string): { root: number; tones: number[] } => parseChord(text);
/** 每小节一个和弦，「1+5」表示半小节一换 */
export interface Slot { chord: Chord; from: number; to: number }
export function chordTimeline(text: string, bars: number, steps: number): Slot[] {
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
const levelAt = (s: Section, x: number) => (Array.isArray(s.level) ? s.level[0] + (s.level[1] - s.level[0]) * x : (s.level as number | undefined) ?? 1);
const vel = (c: string) => (c === 'x' ? 0.85 : c === 'o' ? 0.55 : c === 'X' ? 1 : Number(c) / 9);

/** 半小节过门：s 军鼓、h 高嗵、l 低嗵 */
const FILLS = ['s.sshhll', 'ss.sh.ll', 's.hhslls', '..sshhll', 'sshh.lls'];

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
      const start = time(step) + (o.delay ?? 0) + (part.late ?? 0), dur = Math.max(0.03, time(step + len) - time(step)) * (part.gate ?? 0.96), loud = Math.round(Math.min(1, Math.max(0.12, v)) * 12) / 12;
      const key = `${midi}|${dur.toFixed(3)}|${loud}|${o.from ?? ''}|${seed++ % 3}`; let b = cache.get(key);
      if (!b) { b = inst({ midi, dur, vel: loud, seed: seedOf(key + name), ...(o.from !== undefined ? { from: o.from } : {}) }); cache.set(key, b); }
      // 高低音左右铺开，听感更宽
      bus.add(b, Math.max(0, Math.round((start + human(0.007)) * SR)), 1, Math.max(-1, Math.min(1, (part.pan ?? 0) + (o.pan ?? 0))));
    };
    /** 收尾的合奏：分解和弦上行铺开，旋律落到最近的和弦音，其余一起奏响 */
    const finish = (chord: Chord, key: number, oct: number, at: number, len: number, level: number, before: number[] | null, last: number | null) => {
      const notes = voice(chord, key, 60 + oct, before), low = (key + chord.bass) % 12;
      if (part.play === 'bass') play(low + (low < 4 ? 36 : 24) + oct, at, len, 0.9 * level);
      else if (part.play === 'mel') {
        const from = (last ?? key + 12 + oct) - (part.under ? 5 : 0), stable = chord.tones.slice(0, 3).map((t) => (key + chord.root + t) % 12);
        const goal = Array.from({ length: 13 }, (_, i) => from - 6 + i).filter((m) => stable.includes(m % 12)).sort((a, b) => Math.abs(a - from) + stable.indexOf(a % 12) * 0.8 - Math.abs(b - from) - stable.indexOf(b % 12) * 0.8)[0] ?? from;
        play(goal, at, len * 0.8, 0.82 * level);
      } else if (part.play === 'arp') [...notes, ...notes.map((n) => n + 12)].slice(0, 6).forEach((m, i) => play(m, at + i * 0.75, len - i * 0.75, (0.6 + i * 0.05) * level, { pan: (i / 5 - 0.5) * 0.5 }));
      else notes.forEach((m, i) => play(m, at, len, 0.85 * level, { delay: part.play === 'pad' ? 0 : i * 0.016, pan: (i / Math.max(1, notes.length - 1) - 0.5) * 0.4 }));
      if (part.play === 'pad') breaths.push({ from: at, to: at + len * 2 });
    };
    let bar = 0, previous: number[] | null = null, sung: number | null = null;
    const breaths: { from: number; to: number }[] = [];
    for (const s of song.form) {
      const on = s.parts === '*' || s.parts.split(/\s+/).includes(name), origin = bar * steps, key = song.key + (s.transpose ?? 0), oct = (part.oct ?? 0) * 12, all = s.bars * steps, stop = all - (s.cut ?? 0);
      bar += s.bars;
      if (!on) continue;
      const slots = chordTimeline(s.end ?? song.chords[s.ch]!, s.bars, steps), chordAt = (st: number) => slots.find((x) => st >= x.from && st < x.to)!, levelOf = (st: number) => levelAt(s, st / all);
      if (s.end) { finish(slots[0]!.chord, key, oct, origin, all, levelOf(0), previous, sung); continue; }
      if (part.play === 'mel') {
        const text = song.melodies?.[part.mel ?? s.mel ?? '']; if (!text) continue;
        const notes = parseMelody(text, scale), length = notes.reduce((n, x) => Math.max(n, x.step + x.len), 0);
        if (length % steps) throw new Error(`${song.id} 的旋律 ${part.mel ?? s.mel} 不是整小节：${length}/${steps}`);
        const pitches = notes.flatMap((n) => (n.semi === null ? [] : [n.semi])), floor = Math.min(...pitches), span = Math.max(1, Math.max(...pitches) - floor);
        let last: number | undefined, lastEnd = -1;
        for (let rep = 0; rep * length < all; rep++) for (const n of notes) {
          const st = rep * length + n.step; if (n.semi === null || st >= all) continue;
          let midi = key + 12 + n.semi + oct;
          // 乐句：越高越响，长音给足，弱拍的短音收着；每四小节里中段略强
          const strong = st % steps === 0 ? 0.08 : st % 4 === 0 ? 0.03 : -0.05, arc = Math.sin(((st % (4 * steps)) / (4 * steps)) * Math.PI) * 0.07, height = ((n.semi - floor) / span) * 0.16;
          sung = midi;
          if (part.under) { const { chord } = chordAt(st), pcs = chord.tones.map((t) => (key + chord.root + t) % 12); let m = midi - 3; while (!pcs.includes(((m % 12) + 12) % 12)) m--; midi = m; }
          play(midi, origin + st, Math.min(n.len, all - st), (0.6 + strong + arc + height + human(0.07)) * levelOf(st), part.legato && last !== undefined && lastEnd === st ? { from: last } : {});
          last = midi; lastEnd = st + n.len;
        }
        continue;
      }
      if (part.play === 'bass') {
        const pat = s.pats?.[name] ?? part.pat ?? '0' + '-'.repeat(steps - 1);
        for (let st = 0; st < stop; st++) {
          const c = pat[st % pat.length]!; if (c === '-' || c === '.') continue;
          let len = 1; while (st + len < stop && pat[(st + len) % pat.length] === '-' && chordAt(st + len) === chordAt(st)) len++;
          const { chord } = chordAt(st), low = (key + chord.bass) % 12, base = low + (low < 4 ? 36 : 24) + oct, third = chord.tones.find((t) => t === 3 || t === 4) ?? 5;
          const next = chordAt(Math.min(all - 1, st + len)).chord, note = c === '5' ? base + 7 : c === '8' ? base + 12 : c === '3' ? base + third : c === '7' ? base + 10 : c === '6' ? base + 9 : c === 'n' ? (key + next.bass) % 12 + ((key + next.bass) % 12 < 4 ? 36 : 24) + oct - 1 : base;
          play(note, origin + st, len, (0.76 + (st % steps === 0 ? 0.14 : st % 4 === 0 ? 0.06 : 0) + human(0.08)) * levelOf(st));
        }
        continue;
      }
      for (const slot of slots) {
        const notes: number[] = voice(slot.chord, key, 60 + oct, previous); previous = notes;
        if (slot.from >= stop) continue;
        const until = Math.min(slot.to, stop);
        if (part.play === 'pad') { notes.forEach((m, i) => play(m, origin + slot.from, until - slot.from, 0.7 * levelOf(slot.from), { pan: (i / Math.max(1, notes.length - 1) - 0.5) * 0.5 })); breaths.push({ from: origin + slot.from, to: origin + slot.to }); continue; }
        const pat = s.pats?.[name] ?? part.pat!, ladder = [...notes, ...notes.map((n) => n + 12), ...notes.map((n) => n + 24)];
        for (let st = slot.from; st < until; st++) {
          const c = pat[st % pat.length]!; if (c === '-' || c === '.') continue;
          const level = levelOf(st);
          let len = 1; while (st + len < until && pat[(st + len) % pat.length] === '-') len++;
          if (part.play === 'arp') { const k = parseInt(c, 16); play(ladder[Math.min(k, ladder.length - 1)]!, origin + st, len, (0.56 + (st % steps === 0 ? 0.24 : st % 4 === 0 ? 0.12 : 0) + k * 0.012 + human(0.12)) * level, { pan: ((k % 5) / 4 - 0.5) * 0.5 }); continue; }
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
    if (part.swell) for (const b of breaths) {
      const a = Math.round(time(b.from) * SR), z = Math.min(total, Math.round(time(b.to) * SR));
      for (let i = a; i < z; i++) { const g = 1 - part.swell * 0.5 * (1 - Math.sin(((i - a) / (z - a)) * Math.PI)); bus.l[i]! *= g; bus.r[i]! *= g; }
    }
    // 先统一各声部响度，vol 才有可比性
    const l = loudness(bus), g = db(-20 - l + part.vol); gainAll(bus, Number.isFinite(g) ? Math.min(g, 60) : 0);
    queue.push({ bus, part });
  }

  // 鼓
  const drums = new Bus(total), effects = new Bus(total); let bar = 0;
  const PAN: Record<string, number> = { hat: 0.18, hatOpen: 0.2, ride: 0.3, shaker: -0.35, tamb: 0.4, conga: -0.3, congaLow: -0.2, tomHi: -0.25, tomLow: 0.25, block: 0.35, blockLow: 0.2, rim: -0.15 };
  song.form.forEach((s, index) => {
    const kit = s.drums ? song.drums?.[s.drums] : undefined, origin = bar * steps, all = s.bars * steps, stop = all - (s.cut ?? 0), next = song.form[index + 1]; bar += s.bars;
    const hit = (name: string, st: number, v: number, pan = PAN[name] ?? 0) => {
      const isKick = /^(kick|nesKick)/.test(name), at = Math.max(0, time(origin + st) + human(isKick ? 0.002 : 0.006));
      drums.add(strike(name, v, Math.floor(random() * 4)), Math.round(at * SR), v, pan); if (isKick && v > 0.4) kicks.push(at);
    };
    if (s.crash && song.drums) drums.add(drum('crash'), Math.round(time(origin) * SR), 0.42, 0.25);
    if (s.lift) {
      const length = steps * stepS, from = Math.round(time(origin + all - steps) * SR), n = Math.round(length * SR), rise = drum('riser'), cymbal = drum('crash').slice(0, n).reverse(), swept = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / n) * (rise.length - 2), k = Math.floor(x); swept[i] = rise[k]! + (rise[k + 1]! - rise[k]!) * (x - k); }
      const pad = new Float32Array(n); pad.set(cymbal, n - cymbal.length); effects.add(pad, from, 1, -0.2); effects.add(swept, from, 0.9, 0.2);
    }
    if (!kit) return;
    const names = Object.keys(kit), main = ['snareLofi', 'nesSnare', 'snareBig', 'snare', 'clap'].find((n) => kit[n]);
    if (s.end) { for (const name of names) if (/^(kick|nesKick|taiko|cymbalCn)/.test(name)) hit(name, 0, 0.95); return; }
    for (const [name, pat] of Object.entries(kit)) {
      const isKick = /^(kick|nesKick)/.test(name), light = /^(hat|shaker|ride|brush|tamb)/.test(name);
      for (let st = 0; st < stop; st++) {
        const c = pat[st % pat.length]!; if (c === '.' || c === '-') continue;
        if (s.fill && st >= all - steps / 2 && !isKick && !light) continue;
        // 每四小节最后一个反拍换成开镲，循环听起来有句读
        if (name === 'hat' && !kit.hatOpen && steps === 16 && st % 64 === 62 && st < all - 2) { hit('hatOpen', st, 0.5 * levelOf(st)); continue; }
        // r：两个三十二分音符；t：跨两格的三连音
        if (c === 'r' || c === 't') { for (let i = 0; i < (c === 'r' ? 2 : 3); i++) hit(name, st + i * (c === 'r' ? 0.5 : 2 / 3), (0.55 + i * 0.1) * levelOf(st)); continue; }
        hit(name, st, (c === 'x' ? 0.88 : Number(c) / 9) * levelOf(st) * (1 + human(light ? 0.22 : 0.1)));
      }
    }
    const f = all - steps / 2, soft = levelOf(all - 1);
    if (s.fill) { const roll = FILLS[(seedOf(song.id) + index) % FILLS.length]!; for (let i = 0; i < steps / 2; i++) { const c = roll[i % roll.length]!; if (c === '.') continue; const tom = main === 'snare' || main === 'snareBig'; hit(c === 'h' && tom ? 'tomHi' : c === 'l' && tom ? 'tomLow' : main ?? 'snare', f + i, (0.42 + (i / steps) * 0.85) * soft); } }
    // 段落交界的小过门：三个渐强的弱音，提示要换段
    else if (s.fill !== false && !s.cut && !s.lift && main && main !== 'clap' && next?.drums && s.bars >= 4) for (const [st, v] of [[all - 3, 0.22], [all - 2, 0.36], [all - 1, 0.5]] as const) hit(main, st, v * soft);
    function levelOf(st: number) { return levelAt(s, st / all); }
  });
  const fx = loudness(effects); if (Number.isFinite(fx) && fx > -70) { gainAll(effects, db(-25 - fx)); dry.mix(effects, 1); wet.mix(effects, 0.2); }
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
