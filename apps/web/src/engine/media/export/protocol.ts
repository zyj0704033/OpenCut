import type { Asset, Draft } from '@opencut/core';
import type { ExportOptions, ExportProgress, ExportResult, FaceRequest, MatteRequest } from '@/contracts';

/** 主线程 → 导出线程 */
export type ToExport =
  | { start: { draft: Draft; options: ExportOptions } }
  | { abort: true }
  | { reply: number; value: unknown };
/** 只能在主线程完成的工作：浏览器整段解码声音、矢量图栅格化、智能抠像与人脸（模型在那里） */
export interface HostJobs { decode: Asset; svg: Blob; matte: MatteRequest; faces: FaceRequest }
export type HostJob = { [K in keyof HostJobs]: { ask: number; kind: K; data: HostJobs[K] } }[keyof HostJobs];
/** 导出线程 → 主线程 */
export type FromExport = { ready: true } | HostJob | { progress: ExportProgress } | { done: ExportResult } | { failed: { name: string; message: string } };
