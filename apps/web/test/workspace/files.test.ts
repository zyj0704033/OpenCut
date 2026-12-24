import { describe, expect, it } from 'vitest';
import { createDraft, type Asset, type Draft } from '@opencut/core';
import { packProject, packTar, relinkDraft, unpackProject, unpackTar } from '@/workspace/lib/project-file.ts';
import { DEFAULT_EXPORT, estimateBytes, formatBytes, formatDuration, outputSize, planExport } from '@/workspace/lib/export-plan.ts';

const asset = (id: string, key: string): Asset => ({ id, type: 'video', name: `${id}.mp4`, source: { kind: 'file', key }, mimeType: 'video/mp4', sizeBytes: 3, durationMs: 1000, width: 10, height: 10, fps: 30, hasAudio: false, codec: '', folder: '', addedAtMs: 0 });
const draft = (): Draft => ({ ...createDraft({ id: 'draft_a', name: '旅行' }), nextId: 4, assets: { asset_1: asset('asset_1', 'k1'), asset_2: asset('asset_2', 'k2'), asset_3: asset('asset_3', 'k1') } });

describe('工程文件', () => {
  it('打包再读取内容一致，丢失的素材给出名称', async () => {
    const bytes = new Uint8Array(1500).map((_, i) => i % 251);
    const { blob, missing } = await packProject(draft(), new Blob(['jpg']), async (key) => (key === 'k1' ? new Blob([bytes]) : null));
    expect(missing).toEqual(['asset_2.mp4']);
    expect(blob.size % 512).toBe(0);
    const back = await unpackProject(blob);
    expect(back.draft).toEqual(draft());
    expect([...back.files.keys()]).toEqual(['k1']);
    expect(new Uint8Array(await back.files.get('k1')!.arrayBuffer())).toEqual(bytes);
    expect(await back.cover!.text()).toBe('jpg');
    const linked = relinkDraft(back.draft, 'draft_b', new Map([['k1', 'n1']]));
    expect(linked.id).toBe('draft_b'); expect(linked.assets.asset_3!.source).toEqual({ kind: 'file', key: 'n1' });
  });
  it('系统 tar 能读懂', async () => {
    const { execFileSync } = await import('node:child_process');
    const blob = packTar([{ name: 'draft.json', blob: new Blob(['{"a":1}']) }, { name: 'assets/x', blob: new Blob(['hello']) }]);
    const out = execFileSync('tar', ['-xO', 'assets/x'], { input: Buffer.from(await blob.arrayBuffer()) });
    expect(out.toString()).toBe('hello');
  });
  it('识别损坏、残缺与无关文件', async () => {
    const good = packTar([{ name: 'draft.json', blob: new Blob([JSON.stringify(draft())]) }]);
    await expect(unpackTar(good.slice(0, 900))).rejects.toThrow('不完整');
    await expect(unpackProject(new Blob([new Uint8Array(1024).fill(7)]))).rejects.toThrow('损坏');
    await expect(unpackProject(new Blob([]))).rejects.toThrow('不是');
    expect((await unpackProject(new Blob([JSON.stringify(draft())]))).draft.name).toBe('旅行');
  });
});

describe('导出参数', () => {
  const canvas = { ...createDraft({ id: 'd' }).canvas, width: 1920, height: 1080, fps: 30 };
  const all = { formats: ['mp4', 'webm', 'gif', 'mp3', 'wav'] as const, videoCodecs: ['h264', 'vp9'] as const, maxHeight: 2160 };
  const caps = { formats: [...all.formats], videoCodecs: [...all.videoCodecs], maxHeight: 2160, audioCodecs: { mp4: 'aac' as const, webm: 'opus' as const } };
  it('缺省跟随画布', () => {
    expect(planExport(DEFAULT_EXPORT, canvas, 'a', caps)).toMatchObject({ format: 'mp4', width: 1920, height: 1080, fps: 30, videoCodec: 'h264', videoBitrate: 10e6 });
  });
  it('竖屏按短边换算，不支持的编码回退', () => {
    expect(outputSize({ width: 1080, height: 1920 }, 720)).toEqual({ width: 720, height: 1280 });
    expect(planExport({ ...DEFAULT_EXPORT, codec: 'hevc' }, canvas, 'a', caps).videoCodec).toBe('h264');
    expect(planExport({ ...DEFAULT_EXPORT, format: 'webm' }, canvas, 'a', caps).videoCodec).toBe('vp9');
  });
  it('音频与 GIF', () => {
    expect(planExport({ ...DEFAULT_EXPORT, kind: 'audio' }, canvas, 'a', { ...caps, formats: ['mp4', 'wav'] }).format).toBe('wav');
    // m4a 不可用时退到 mp3；采样率与声道只在仅音频时给出
    const audio = { ...DEFAULT_EXPORT, kind: 'audio' as const, audioFormat: 'm4a' as const, sampleRate: 44100 as const, channels: 1 as const };
    expect(planExport(audio, canvas, 'a', caps)).toMatchObject({ format: 'mp3', audioSampleRate: 44100, audioChannels: 1 });
    expect(planExport(audio, canvas, 'a', { ...caps, formats: ['mp4', 'm4a', 'mp3', 'wav'] }).format).toBe('m4a');
    expect(estimateBytes(planExport({ ...audio, audioFormat: 'wav' }, canvas, 'a', caps), 1000)).toBe(88_200);
    expect(planExport(DEFAULT_EXPORT, canvas, 'a', caps).audioSampleRate).toBeUndefined();
    expect(planExport({ ...DEFAULT_EXPORT, kind: 'gif' }, canvas, 'a', caps)).toMatchObject({ format: 'gif', width: 640, height: 360, fps: 15 });
  });
  it('大小与时长显示', () => {
    expect(formatBytes(estimateBytes(planExport(DEFAULT_EXPORT, canvas, 'a', caps), 60_000))).toBe('72.9 MB');
    expect(formatBytes(1023)).toBe('1023 B'); expect(formatDuration(3_725_000)).toBe('1:02:05'); expect(formatDuration(61_200)).toBe('01:01');
  });
});

describe('时间输入', () => {
  it('接受秒、分秒与时间码', async () => {
    const { parseTimecode } = await import('@/workspace/lib/timecode.ts');
    expect(parseTimecode('12.5', 30)).toBe(12_500); expect(parseTimecode('19:23', 30)).toBe(19_767);
    expect(parseTimecode('1:30:00', 30)).toBe(90_000); expect(parseTimecode('1:30.5', 30)).toBe(90_500); expect(parseTimecode('00:00:05:12', 30)).toBe(5400); expect(parseTimecode(' 5s ', 30)).toBe(5000);
    expect(parseTimecode('一分钟', 30)).toBeNull(); expect(parseTimecode('1:2:3:4:5', 30)).toBeNull();
  });
});
