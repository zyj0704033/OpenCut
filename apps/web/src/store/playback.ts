import { create } from 'zustand';

/** 播放状态。timeMs 播放时每帧更新：组件应只订阅所需字段，画播放头可用 playbackStore.subscribe 直接改样式。
 *  写入方只有 PlaybackController（以及 durationMs 由应用层随草稿更新）；其他代码通过 services.media.player 控制播放。 */
export interface PlaybackState {
  timeMs: number;
  playing: boolean;
  /** 当前监看内容（时间线或素材）的总时长 */
  durationMs: number;
  /** 播放倍速，仅影响预览 */
  rate: number;
  volume: number;
  muted: boolean;
  loop: boolean;
  /** 解码跟不上，正在等待 */
  buffering: boolean;
  /** 预览轴：画面临时显示的时刻，播放头不动；null 表示画面与播放头一致 */
  scrubMs: number | null;
  /** 监看素材期间，时间线播放头停留的位置；监看时间线时为 null */
  parkedMs: number | null;
  /** 播放时预览的清晰度比例：1 为正常，机器吃力时自动降低，停下恢复 */
  previewScale: number;
}
export const playbackStore = create<PlaybackState>(() => ({ timeMs: 0, playing: false, durationMs: 0, rate: 1, volume: 1, muted: false, loop: false, buffering: false, scrubMs: null, parkedMs: null, previewScale: 1 }));
/** 时间线播放头：监看素材时 timeMs 是素材时间，时间线上的操作都用这里的值 */
export const headTime = ({ timeMs, parkedMs } = playbackStore.getState()): number => parkedMs ?? timeMs;
export const usePlayback = playbackStore;
/** 画面实际显示的时刻：播放头停在片尾时，显示最后一帧而不是黑屏 */
export const shownTime = (timeMs: number, durationMs: number): number => Math.min(timeMs, Math.max(0, durationMs - 1));
