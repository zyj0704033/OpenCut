import type { Segment, Span } from './types.ts';
import type { AsrModel } from '../models/registry.ts';

/** Worker 中的重活。每个方法的参数与返回值都可结构化克隆 */
export interface AiMethods {
  /** 16kHz 单声道 → 逐词文稿。partial 逐段给出已识别内容 */
  transcribe(p: { samples: Float32Array; model: AsrModel['id']; language: string | null; /** 尽量保留语气词和重复，用于文稿剪辑 */ verbatim?: boolean }): { language: string; segments: Segment[] };
  /** 16kHz 单声道 → 说话段 */
  detectSpeech(p: { samples: Float32Array }): Span[];
  /** 文字 → 24kHz 单声道 */
  speak(p: { text: string; voice: string; speed: number }): { samples: Float32Array; sampleRate: number };
  /** 小图 → 前景不透明度 0..255，尺寸同输入 */
  matte(p: { image: ImageBitmap; target: 'person' | 'foreground' }): { mask: Uint8Array<ArrayBuffer>; width: number; height: number };
}
export type AiMethod = keyof AiMethods;
export type AiParams<M extends AiMethod> = Parameters<AiMethods[M]>[0];
export type AiResult<M extends AiMethod> = ReturnType<AiMethods[M]>;
export interface Progress { phase: 'download' | 'load' | 'run'; ratio: number; /** 下载时的字节数 */ loaded?: number; total?: number; /** transcribe 已识别的段 */ partial?: Segment[] }

export type ToWorker = { type: 'call'; id: number; method: AiMethod; params: unknown; hosts: string[] } | { type: 'cancel'; id: number };
export type FromWorker = { type: 'progress'; id: number; progress: Progress } | { type: 'result'; id: number; result: unknown } | { type: 'error'; id: number; name: string; message: string };
