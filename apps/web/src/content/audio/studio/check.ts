import { MODES, chordTimeline, parseMelody, type Song } from './song.ts';

/** 谱面检查：不听也能发现的错误。返回问题列表，空数组为通过 */
export function checkSong(song: Song): string[] {
  const out: string[] = [], steps = song.steps ?? 16, say = (text: string) => { if (!out.includes(text)) out.push(text); };
  const pattern = (name: string, pat: string | undefined, allowed: RegExp) => { if (pat === undefined) return; if (pat.length % steps) say(`${name} 的节奏型长 ${pat.length}，不是整小节`); if (!allowed.test(pat)) say(`${name} 的节奏型有无效字符 ${pat}`); };
  const GRID = { pad: /^$/, mel: /^$/, comp: /^[xXo1-9.-]+$/, strum: /^[xXo1-9.-]+$/, arp: /^[0-9a-f.-]+$/, bass: /^[035678n.-]+$/ };
  for (const [name, p] of Object.entries(song.parts)) pattern(name, p.pat, GRID[p.play]);
  for (const [kit, drums] of Object.entries(song.drums ?? {})) for (const [name, pat] of Object.entries(drums)) pattern(`${kit}.${name}`, pat, /^[1-9xrt.-]+$/);
  const heard = new Set<string>(), playing = new Set<string>();
  let strong = 0, chordal = 0;
  song.form.forEach((s, i) => {
    const names = s.parts === '*' ? Object.keys(song.parts) : s.parts.split(/\s+/), where = `第 ${i + 1} 段`;
    for (const n of names) if (!song.parts[n]) say(`${where}没有声部 ${n}`); else playing.add(n);
    if (s.drums && !song.drums?.[s.drums]) say(`${where}没有鼓组 ${s.drums}`);
    if (!song.chords[s.ch]) { say(`${where}没有和弦 ${s.ch}`); return; }
    for (const [n, pat] of Object.entries(s.pats ?? {})) { const p = song.parts[n]; if (!p || !names.includes(n)) say(`${where}改了没有出场的声部 ${n}`); else pattern(`${where} ${n}`, pat, GRID[p.play]); }
    if (s.end) return;
    const slots = chordTimeline(song.chords[s.ch]!, s.bars, steps);
    for (const n of names) {
      const p = song.parts[n], key = p?.play === 'mel' ? p.mel ?? s.mel : undefined, text = key && song.melodies?.[key];
      if (p?.play === 'mel' && !text) say(`${where} ${n} 没有旋律 ${key ?? ''}`);
      if (!text || p?.under) continue;
      const notes = parseMelody(text, MODES[song.mode]), length = notes.reduce((x, v) => Math.max(x, v.step + v.len), 0);
      if (length % steps) say(`旋律 ${key} 不是整小节：${length}`);
      const sung = notes.flatMap((v) => (v.semi === null ? [] : [v.semi])); if (Math.max(...sung) - Math.min(...sung) > 26) say(`旋律 ${key} 音域过宽`);
      if (heard.has(`${key}|${s.ch}|${s.bars}`)) continue; heard.add(`${key}|${s.ch}|${s.bars}`);
      for (let rep = 0; rep * length < s.bars * steps; rep++) for (const v of notes) {
        const st = rep * length + v.step; if (v.semi === null || st >= s.bars * steps || (v.step % 4 && v.len < 4)) continue;
        const { chord } = slots.find((x) => st >= x.from && st < x.to)!, pc = (((v.semi - chord.root) % 12) + 12) % 12, tones = chord.tones.map((t) => t % 12);
        strong++; if (tones.includes(pc)) chordal++;
        // 长音比和弦音高半音，听起来就是弹错
        else if (v.len >= 6 && tones.includes((pc + 11) % 12)) say(`旋律 ${key} 第 ${Math.floor(st / steps) + 1} 小节的长音与和弦相撞`);
      }
    }
  });
  for (const n of Object.keys(song.parts)) if (!playing.has(n)) say(`声部 ${n} 从未出场`);
  if (strong && chordal / strong < 0.6) say(`旋律重拍只有 ${Math.round((chordal / strong) * 100)}% 落在和弦音上`);
  const last = song.form.at(-1)!, root = last.end ? chordTimeline(last.end, 1, steps)[0]!.chord.root : -1;
  if (!last.end) say('没有收尾'); else if (root !== 0 && root !== 9) say(`没有收在主和弦上：${last.end}`);
  if (new Set(song.form.map((s) => JSON.stringify([s.parts, s.drums, s.pats]))).size < 3) say('编制全曲不变');
  return out;
}
