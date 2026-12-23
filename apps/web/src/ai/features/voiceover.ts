import { call, clipEnd, type RawCall, type TextClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { VOICES } from '../models/registry.ts';
import { callAi } from '../worker/client.ts';
import { clipsOf, Notice, requireClips, seconds, type FeatureContext, type FeatureResult } from './common.ts';

interface Spoken { key: string; durationMs: number; sizeBytes: number }
/** 同样的文字、音色、语速只合成一次 */
const spoken = new Map<string, Spoken>();

/** 16 位单声道 WAV */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767);
  const head = new DataView(new ArrayBuffer(44)), text = (at: number, s: string) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); text(8, 'WAVEfmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, sampleRate, true); head.setUint32(28, sampleRate * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true); text(36, 'data'); head.setUint32(40, pcm.byteLength, true);
  return new Blob([head, pcm], { type: 'audio/wav' });
}
export interface VoiceoverOptions {
  /** 朗读这些文字片段，声音放在各自的位置 */
  clipIds?: string[] | undefined;
  /** 直接朗读一段文字，放在 atMs */
  text?: string | undefined; atMs?: number | undefined;
  voice: string; speed?: number;
}
export async function voiceover(ctx: FeatureContext, p: VoiceoverOptions): Promise<FeatureResult> {
  if (!VOICES.some((v) => v.id === p.voice)) throw new Notice(`没有音色 ${p.voice}，可用：${VOICES.map((v) => `${v.id}(${v.name})`).join('、')}`);
  const content = (c: TextClip) => (c.text.template ? c.text.template.slots.join('，') : c.text.content).replace(/\s*\n\s*/g, '，').trim();
  const jobs = p.text?.trim() ? [{ text: p.text.trim(), atMs: p.atMs ?? 0, room: Infinity, name: '' }]
    : requireClips(ctx, p.clipIds, (c): c is TextClip => c.type === 'text' && content(c) !== '', '文字').sort((a, b) => a.startMs - b.startMs)
      .map((c, i, list) => ({ text: content(c), atMs: c.startMs, room: (list[i + 1] && list[i + 1]!.startMs >= clipEnd(c) ? list[i + 1]!.startMs : list[i + 1] ? clipEnd(c) : Infinity) - c.startMs, name: c.id }));
  const calls: RawCall[] = [], baseSpeed = p.speed ?? 1;
  let total = 0, track = -1;
  for (const [i, job] of jobs.entries()) {
    const progress = ctx.job.worker(`朗读 ${i + 1}/${jobs.length}`, i / jobs.length, (i + 1) / jobs.length);
    const speak = async (speed: number): Promise<Spoken> => {
      const id = `${p.voice}|${speed.toFixed(2)}|${job.text}`, known = spoken.get(id);
      if (known) return known;
      const r = await callAi('speak', { text: job.text, voice: p.voice, speed }, { signal: ctx.job.signal, onProgress: progress }), file = encodeWav(r.samples, r.sampleRate);
      const made = { key: await services().files.put(file), durationMs: Math.round((r.samples.length / r.sampleRate) * 1000), sizeBytes: file.size };
      spoken.set(id, made);
      return made;
    };
    let r = await speak(baseSpeed);
    // 念不完就适当加快，仍放不下则由时间线自动换轨
    const over = r.durationMs / job.room;
    if (over > 1.03 && baseSpeed < 1.4) r = await speak(Math.min(1.4, baseSpeed * over * 1.02));
    calls.push(call('add_asset', { type: 'audio', name: `朗读：${job.text.slice(0, 12)}${job.text.length > 12 ? '…' : ''}`, source: { kind: 'file', key: r.key }, mimeType: 'audio/wav', sizeBytes: r.sizeBytes, durationMs: r.durationMs, hasAudio: true, codec: 'pcm', addedAtMs: Date.now(), folder: '朗读' }));
    calls.push({ name: 'add_clip', params: { assetId: `$${calls.length - 1}.assetId`, atMs: job.atMs, sequenceId: ctx.sequenceId, trackId: track < 0 ? 'new' : `$${track}.trackId`, conflict: 'newTrack' } });
    if (track < 0) track = calls.length - 1;
    total += r.durationMs;
  }
  return { calls, summary: `已生成 ${jobs.length} 段朗读，共 ${seconds(total)}`, label: '文本朗读' };
}
export const hasText = (ctx: Pick<FeatureContext, 'draft' | 'sequenceId'>) => clipsOf(ctx.draft, ctx.sequenceId).some((c) => c.type === 'text');
