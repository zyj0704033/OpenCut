import { catalog, type AudioResource } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { checkSong } from '@/content/audio/studio/check.ts';
import { strike } from '@/content/audio/studio/drums.ts';
import { renderSong, type Song } from '@/content/audio/studio/song.ts';
import { songs } from '@/content/audio/studio/songs.ts';

describe('配乐谱面', () => {
  it.each(songs.map((s) => [s.id, s] as const))('%s：和声、节奏型与收尾都合理，时长与登记一致', (id, song) => {
    expect(checkSong(song)).toEqual([]);
    const steps = song.steps ?? 16, bars = song.form.reduce((n, s) => n + s.bars, 0), ms = (bars * steps * 15 / song.bpm + (song.tail ?? 2.5)) * 1000;
    const resource = catalog.get(`music_${id}`) as AudioResource;
    expect(Math.abs(ms - resource.durationMs)).toBeLessThan(30);
    expect(resource.bpm! * (steps === 12 && id === 'jazz_cafe' ? 3 / 4 : 1)).toBe(song.bpm);
  });
  it('检查能发现写错的谱', () => {
    const song = songs[0]!, broken: Song = { ...song, melodies: { ...song.melodies, A: "4:16 | 4:16" }, form: [{ bars: 2, ch: 'A', mel: 'A', parts: 'whistle nobody' }] };
    const found = checkSong(broken).join();
    for (const text of ['没有声部 nobody', '没有收尾', '相撞']) expect(found).toContain(text);
  });
});

const tiny = (form: Song['form']): Song => ({ id: 'tiny', bpm: 120, key: 60, mode: 'major', chords: { A: '1 4' }, melodies: { A: '1:8 3:8 | 4:8 6:8' }, parts: { box: { inst: 'musicBox', play: 'mel', vol: 0 } }, drums: { a: { hat: '9.9.9.9.9.9.9.9.' } }, form, tail: 1 });
const rms = (x: Float32Array, from: number, to: number) => { let e = 0; const a = Math.round(from * 48_000), b = Math.round(to * 48_000); for (let i = a; i < b; i++) e += x[i]! ** 2; return Math.sqrt(e / (b - a)); };
describe('配乐编排', () => {
  it('段尾的停顿让声音明显落下', () => {
    const plain = renderSong(tiny([{ bars: 2, ch: 'A', parts: 'box', drums: 'a' }])).bus.l, cut = renderSong(tiny([{ bars: 2, ch: 'A', parts: 'box', drums: 'a', cut: 4 }])).bus.l;
    // 最后一拍没有新的敲击，只剩旋律余音
    const attack = (x: Float32Array) => { let m = 0; for (let i = Math.round(3.52 * 48_000); i < 3.98 * 48_000; i++) m = Math.max(m, Math.abs(x[i]! - x[i - 1]!)); return m; };
    expect(attack(cut)).toBeLessThan(attack(plain) * 0.7);
  });
  it('收尾合奏一次后自然衰减', () => {
    const { l } = renderSong(tiny([{ bars: 1, ch: 'A', mel: 'A', parts: 'box' }, { bars: 1, ch: 'A', parts: 'box', end: '1' }])).bus;
    expect(rms(l, 2, 2.4)).toBeGreaterThan(rms(l, 3.4, 3.8) * 1.5);
    expect(rms(l, 4.8, 5)).toBeLessThan(0.02);
  });
  it('真鼓连续敲击不完全相同，机器鼓每下一致', () => {
    expect(strike('snare', 0.9, 0)).not.toEqual(strike('snare', 0.9, 1));
    expect(strike('snare', 0.3, 0)).not.toEqual(strike('snare', 0.9, 0));
    expect(strike('kick808', 0.3, 0)).toBe(strike('kick808', 0.9, 3));
  });
});
