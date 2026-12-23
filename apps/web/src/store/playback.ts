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
}
export const playbackStore = create<PlaybackState>(() => ({ timeMs: 0, playing: false, durationMs: 0, rate: 1, volume: 1, muted: false, loop: false, buffering: false }));
export const usePlayback = playbackStore;
