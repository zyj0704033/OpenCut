/// <reference lib="webworker" />
import type { CameraStep } from '@opencut/core';
import { CameraEstimator } from './lib/camera.ts';
import { toGray, type Pixels } from './lib/image.ts';
import { BoxTracker, Frame, type Pose } from './lib/track.ts';

/** 一帧画面；image 为 null 表示与上一帧相同 */
export type MotionIn =
  | { type: 'camera'; width: number; height: number }
  | { type: 'track'; width: number; height: number; pose: Pose }
  | { type: 'frame'; index: number; image: VideoFrame | ImageBitmap | null; rotation: number; /** 先存着，等 reverse 时倒序处理 */ hold?: boolean }
  /** 倒序处理存下的帧。首次调用时从起始画面重新出发 */
  | { type: 'reverse' }
  | { type: 'finish' };
export type MotionOut =
  | { type: 'step'; index: number; pose: Pose | null; score: number }
  /** 收到的帧已处理或存好，可以继续送 */
  | { type: 'taken' }
  | { type: 'camera'; result: { steps: CameraStep[]; cuts: number[] } | null }
  | { type: 'error'; message: string };
declare const self: DedicatedWorkerGlobalScope;
const post = (m: MotionOut) => self.postMessage(m);

let canvas: OffscreenCanvas, g: OffscreenCanvasRenderingContext2D, camera: CameraEstimator | null = null, tracker: BoxTracker | null = null, start: { frame: Frame; pose: Pose } | null = null, reversed = false;
let last: Pixels | null = null;
const held: { index: number; pixels: Pixels }[] = [];

function read(image: VideoFrame | ImageBitmap, rotation: number): Pixels {
  const { width, height } = canvas, [w, h] = rotation % 180 ? [height, width] : [width, height];
  g.setTransform(1, 0, 0, 1, width / 2, height / 2); g.rotate((rotation * Math.PI) / 180);
  g.drawImage(image, -w / 2, -h / 2, w, h);
  image.close();
  return g.getImageData(0, 0, width, height);
}
function track(index: number, pixels: Pixels): void {
  const frame = new Frame(pixels);
  if (!tracker) { tracker = new BoxTracker(frame, start!.pose); start = { frame, pose: start!.pose }; post({ type: 'step', index, pose: start.pose, score: 1 }); return; }
  const { pose, score } = tracker.push(frame);
  post({ type: 'step', index, pose, score });
}
self.onmessage = ({ data }: MessageEvent<MotionIn>) => {
  try {
    if (data.type === 'camera' || data.type === 'track') {
      canvas = new OffscreenCanvas(data.width, data.height);
      g = canvas.getContext('2d', { willReadFrequently: true })!;
      // 每帧整幅替换，透明素材不叠出上一帧的残影
      g.globalCompositeOperation = 'copy';
      g.imageSmoothingQuality = 'medium';
      if (data.type === 'camera') camera = new CameraEstimator(); else start = { frame: null as unknown as Frame, pose: data.pose };
    } else if (data.type === 'frame') {
      const { image, index } = data;
      if (camera) { if (image) camera.push(toGray(read(image, data.rotation))); else camera.repeat(); }
      else {
        const pixels = image ? read(image, data.rotation) : last;
        last = pixels;
        if (pixels) { if (data.hold) held.push({ index, pixels }); else track(index, pixels); }
      }
      post({ type: 'taken' });
    } else if (data.type === 'reverse') {
      if (!reversed) { reversed = true; tracker = new BoxTracker(start!.frame, start!.pose); }
      for (const { index, pixels } of held.reverse()) track(index, pixels);
      held.length = 0; last = null;
      post({ type: 'taken' });
    } else post({ type: 'camera', result: camera?.finish() ?? null });
  } catch (e) { post({ type: 'error', message: e instanceof Error ? e.message : String(e) }); }
};
