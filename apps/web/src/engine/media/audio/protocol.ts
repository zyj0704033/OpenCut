import type { Asset, Draft } from '@opencut/core';
import type { PcmAudio, Waveform } from '@/contracts';

/** 主线程 → 音频 Worker */
export interface AudioRequests {
  /** 打开一次混音；rate 为预览倍速（保持音调） */
  open: [{ draft: Draft; sequenceId: string; fromMs: number; rate: number }, number];
  /** 顺序取 frames 个采样 */
  pull: [{ session: number; frames: number }, Float32Array<ArrayBuffer>[]];
  /** 顺序取 frames 个采样并编码为 MP3；frames 为 0 时收尾，并给出应写在文件开头的信息帧 */
  mp3: [{ session: number; frames: number; kbps: number }, { data: Uint8Array<ArrayBuffer>; info: Uint8Array<ArrayBuffer> | null }];
  close: [{ session: number }, null];
  decode: [{ asset: Asset; sampleRate: number | null; mono: boolean; fromMs: number; toMs: number | null }, PcmAudio | null];
  analyze: [{ asset: Asset }, Waveform | null];
}
export type RequestName = keyof AudioRequests;
export type ToWorker = { id: number; name: RequestName; params: unknown } | { reply: number; value: unknown };
/** Worker → 主线程：应答、反向请求（取文件、整段解码）、波形的阶段结果 */
export type FromWorker =
  | { id: number; value: unknown } | { id: number; error: string }
  | { ask: number; kind: 'file'; asset: Asset } | { ask: number; kind: 'decode'; asset: Asset }
  | { wave: string; result: Waveform };
export const sourceKey = (asset: Pick<Asset, 'source'>): string => { const s = asset.source; return s.kind === 'file' ? s.key : s.kind === 'resource' ? `resource:${s.resourceId}` : `url:${s.url}`; };
