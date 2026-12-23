import { expect, test } from 'vitest';
import { codecCandidates, locate } from '@/engine/media/encode.ts';
import { PacketList, estimateFps, type VideoTrack } from '@/engine/media/io/types.ts';
import { VideoIndex } from '@/engine/media/video/stream.ts';

const track = (packets: [pts: number, key: boolean][]): VideoTrack => {
  const list = new PacketList();
  for (const [pts, key] of packets) list.push(0, 1, pts * 1000, 33333, key);
  return { kind: 'video', codec: 'avc1.640028', description: null, packets: list.done(), durationMs: 1000, codedWidth: 16, codedHeight: 16, width: 16, height: 16, rotation: 0, fps: 30 };
};

test('重排帧与开放式 GOP：显示顺序、取帧规则、起解关键帧', () => {
  // 解码顺序；第二个关键帧（133ms）之后有两张更早显示的前导帧，必须从第一个关键帧起解
  const index = new VideoIndex(new Blob(), track([[0, true], [67, false], [33, false], [133, true], [100, false], [117, false], [167, false]]));
  expect([...index.times].map((t) => t / 1000)).toEqual([0, 33, 67, 100, 117, 133, 167]);
  expect([index.at(-5), index.at(0), index.at(32.2), index.at(32.3), index.at(66), index.at(1e6)]).toEqual([0, 0, 0, 1, 1, 6]);
  expect([0, 2, 3, 4, 5, 6].map((r) => index.keyFor(r))).toEqual([0, 0, 0, 0, 3, 3]);
  expect(index.longestGop).toBe(4);
  expect([index.keyNear(120, 20), index.keyNear(60, 20), index.keyNear(60, 80)]).toEqual([133, null, 0]);
});
test('编辑列表之前的预热帧（负时刻）只参与解码', () => {
  const index = new VideoIndex(new Blob(), track([[-67, true], [-33, false], [0, false], [33, false]]));
  expect([index.at(0), index.at(33)]).toEqual([2, 3]);
  expect(index.keyFor(2)).toBe(0);
});
test('帧率估计：毫秒抖动、NTSC、可变帧率', () => {
  const of = (times: number[]) => { const l = new PacketList(); times.forEach((t) => l.push(0, 1, t, 0, true)); return estimateFps(l.done()); };
  expect(of(Array.from({ length: 90 }, (_, i) => Math.round((i * 1000) / 30) * 1000))).toBe(30);
  expect(of(Array.from({ length: 90 }, (_, i) => (i * 1001e6) / 30000))).toBe(29.97);
  expect(of([...Array.from({ length: 60 }, (_, i) => i * 33333), 3e6, 3.2e6, 3.5e6])).toBe(30);
  expect(of([0])).toBe(0);
});
test('H.264 级别按分辨率与帧率取够用的最低档', () => {
  expect(codecCandidates('h264', 1280, 720, 30)[0]).toBe('avc1.64001f');
  expect(codecCandidates('h264', 1920, 1080, 30)[0]).toBe('avc1.640028');
  expect(codecCandidates('h264', 1080, 1920, 60)[0]).toBe('avc1.64002a');
  expect(codecCandidates('h264', 3840, 2160, 60)[0]).toBe('avc1.640034');
  expect(codecCandidates('hevc', 3840, 2160, 30)[0]).toBe('hvc1.1.6.L150.B0');
});
test('编码延迟定位', () => {
  const pulse = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i * i * 0.01)), signal = new Float32Array(6000);
  signal.set(pulse, 500 + 2112);
  expect(locate(signal, pulse, 500)).toBe(2112);
});
