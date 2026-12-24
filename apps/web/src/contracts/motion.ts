import type { Asset, Face, Motion } from '@opencut/core';
import type { MediaFrame } from './media.ts';

/** 分析结果，补上 kind、assetId、name 即为 save_motion 的参数 */
export type MotionData = Pick<Motion, 'startMs' | 'stepMs' | 'count' | 'data' | 'cutsMs'>;
export interface AnalyzeOptions { signal?: AbortSignal; /** 0..1 */ onProgress?: (ratio: number) => void }

// ---------- 镜头运动（媒体区实现，供防抖） ----------

export interface CameraAnalyzer {
  /**
   * 分析素材 [startMs, endMs) 内镜头自身的运动，逐帧给出，stepMs 为素材帧间隔。
   * 估计的是背景的整体移动，画面中走动的人和车不应影响结果；切换镜头处写入 cutsMs。
   * 用 core 的 encodeCamera 打包。画面无法分析（纯色、过暗、解码失败）时返回 null；取消时抛 AbortError。
   */
  analyze(asset: Asset, range: { startMs: number; endMs: number }, options?: AnalyzeOptions): Promise<MotionData | null>;
}

// ---------- 目标跟踪（智能区实现，编辑器框选后调用） ----------

/** 目标框：中心与宽高归一化到素材显示画面 0..1，rotation 为顺时针角度 */
export interface TargetBox { x: number; y: number; width: number; height: number; rotation?: number }
export interface TrackRequest {
  asset: Asset;
  /** 框选时所在的素材时刻 */
  atMs: number;
  box: TargetBox;
  /** 从 atMs 向前、向后跟踪到的范围 */
  startMs: number; endMs: number;
}
export interface TrackResult extends MotionData {
  /** 因目标离开画面或被遮挡而提前结束时，说明实际范围与原因；完整跟踪为 null */
  lost: { startMs: number; endMs: number; message: string } | null;
}
export interface ObjectTracker {
  /**
   * 逐帧跟踪，结果按素材帧间隔给出（分析可跳帧，缺的帧插值补齐），轨迹需已去抖。
   * 跟丢时返回丢失之前的部分；一开始就跟不上返回 null；取消时抛 AbortError。
   */
  track(request: TrackRequest, options?: AnalyzeOptions & { /** 每得到一帧就回调，供界面实时画框 */ onSample?: (sourceMs: number, box: TargetBox) => void }): Promise<TrackResult | null>;
}

// ---------- 人脸关键点（智能区实现，渲染区消费，供美颜） ----------

export interface FaceRequest { clipId: string; assetId: string; sourceMs: number; frame: MediaFrame }
/** 点位布局见 core 的 faces.ts，坐标归一化到素材显示画面（已转正，未裁剪、未防抖）。最多 MAX_FACES 张，从大到小；没有人脸为空数组 */
export interface FaceProvider {
  /** 精确取该帧结果，用于导出与定位。任何情况下都必须在有限时间内结束，失败时返回空数组 */
  getFaces(request: FaceRequest): Promise<readonly Face[]>;
  /** 同步取已有结果，没有则返回最接近的一帧或 null，并在后台计算。相邻帧之间需已去抖 */
  peekFaces(request: FaceRequest): readonly Face[] | null;
}
