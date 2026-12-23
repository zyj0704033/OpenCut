import { describe, expect, it } from 'vitest';
import { detectBeats } from '../../src/ai/lib/beats.ts';

const RATE = 11025;
/** 合成鼓点：每拍一个衰减的低频敲击，叠加持续音和噪声 */
function drums(bpm: number, seconds: number, offset = 0.3, noise = 0.02): { samples: Float32Array; beats: number[] } {
  const samples = new Float32Array(RATE * seconds), beats: number[] = [];
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < samples.length; i++) samples[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / RATE) + noise * random();
  for (let t = offset; t < seconds - 0.2; t += 60 / bpm) {
    beats.push(t * 1000);
    for (let i = 0; i < RATE * 0.12; i++) { const at = Math.round(t * RATE) + i; if (at < samples.length) samples[at]! += 0.7 * Math.exp(-i / (RATE * 0.03)) * Math.sin((2 * Math.PI * 90 * i) / RATE + 1); }
  }
  return { samples, beats };
}

describe('节拍检测', () => {
  for (const bpm of [84, 100, 120, 128, 150]) it(`${bpm} BPM`, () => {
    const { samples, beats } = drums(bpm, 20), r = detectBeats(samples, RATE);
    expect(Math.abs(r.bpm! - bpm)).toBeLessThan(1.5);
    // 八成以上的真实节拍附近 40ms 内有检测结果
    const hits = beats.filter((b) => r.beatsMs.some((x) => Math.abs(x - b) < 40)).length;
    expect(hits / beats.length).toBeGreaterThan(0.8);
    expect(r.beatsMs.length).toBeLessThan(beats.length * 1.15);
  });
  it('静音与过短的声音没有节拍', () => {
    expect(detectBeats(new Float32Array(RATE * 10), RATE).beatsMs).toEqual([]);
    expect(detectBeats(new Float32Array(RATE), RATE).beatsMs).toEqual([]);
  });
});
