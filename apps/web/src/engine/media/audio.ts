import { ROOT, collectAudio, getSequence, sequenceDuration, type Asset, type Draft, type MediaSegment } from '@opencut/core';
import type { AssetFiles, MediaEngine, PcmAudio } from '@/contracts';

const RATE = 48000;
const buffers = new Map<string, Promise<AudioBuffer | null>>();
export function loadBuffer(files: AssetFiles, asset: Asset): Promise<AudioBuffer | null> {
  const key = JSON.stringify(asset.source);
  let p = buffers.get(key);
  if (!p) {
    p = files.get(asset).then(async (b) => (b ? new OfflineAudioContext(2, 1, RATE).decodeAudioData(await b.arrayBuffer()) : null)).catch(() => null);
    buffers.set(key, p);
  }
  return p;
}
function reversed(context: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const out = context.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).slice().reverse(), c);
  return out;
}
/** 把一段素材排进音频图。fromMs 为时间线起播点，at 为其对应的音频时钟秒 */
export function schedule(context: BaseAudioContext, output: AudioNode, segment: MediaSegment, buffer: AudioBuffer, fromMs: number, at: number): AudioBufferSourceNode | null {
  const start = Math.max(fromMs, segment.startMs);
  if (start >= segment.endMs) return null;
  const node = context.createBufferSource(), gain = context.createGain();
  node.buffer = segment.reversed ? reversed(context, buffer) : buffer;
  const time = (ms: number) => at + (ms - fromMs) / 1000;
  for (let ms = start; ms <= segment.endMs; ms += 20) {
    const t = Math.max(0, time(ms));
    if (segment.constantRate === null) node.playbackRate.setValueAtTime(segment.rateAt(ms), t);
    gain.gain.linearRampToValueAtTime(segment.gainAt(ms), t);
  }
  if (segment.constantRate !== null) node.playbackRate.value = segment.constantRate;
  if (segment.audio.pitch) node.detune.value = segment.audio.pitch * 100;
  node.connect(gain).connect(output);
  const source = segment.sourceAt(start) / 1000;
  node.start(Math.max(0, time(start)), Math.max(0, segment.reversed ? buffer.duration - source : source));
  node.stop(time(segment.endMs));
  return node;
}
export async function loadSegments(files: AssetFiles, draft: Draft, sequenceId: string): Promise<[MediaSegment, AudioBuffer][]> {
  const loaded = await Promise.all(collectAudio(draft, sequenceId).map(async (s) => [s, await loadBuffer(files, draft.assets[s.assetId]!)] as const));
  return loaded.filter((x): x is [MediaSegment, AudioBuffer] => x[1] !== null);
}
const toPcm = (b: AudioBuffer): PcmAudio => ({ sampleRate: b.sampleRate, channels: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)) });

export async function renderAudio(files: AssetFiles, draft: Draft, options: Parameters<MediaEngine['renderAudio']>[1] = {}): Promise<PcmAudio> {
  const { sequenceId = ROOT, fromMs = 0, sampleRate = RATE } = options;
  const toMs = options.toMs ?? sequenceDuration(getSequence(draft, sequenceId)!);
  const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(((toMs - fromMs) / 1000) * sampleRate)), sampleRate);
  for (const [segment, buffer] of await loadSegments(files, draft, sequenceId)) schedule(context, context.destination, segment, buffer, fromMs, 0);
  options.signal?.throwIfAborted();
  return toPcm(await context.startRendering());
}
export async function decodeAudio(files: AssetFiles, asset: Asset, options: Parameters<MediaEngine['decodeAudio']>[1] = {}): Promise<PcmAudio | null> {
  const buffer = await loadBuffer(files, asset);
  if (!buffer) return null;
  const { sampleRate = buffer.sampleRate, mono = false, fromMs = 0, toMs = buffer.duration * 1000 } = options;
  const context = new OfflineAudioContext(mono ? 1 : buffer.numberOfChannels, Math.max(1, Math.ceil(((toMs - fromMs) / 1000) * sampleRate)), sampleRate);
  const node = context.createBufferSource();
  node.buffer = buffer; node.connect(context.destination); node.start(0, fromMs / 1000);
  return toPcm(await context.startRendering());
}
