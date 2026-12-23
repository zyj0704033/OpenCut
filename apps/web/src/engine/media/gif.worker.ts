import { GIFEncoder, applyPalette, quantize } from 'gifenc';

type Message = { frame: VideoFrame; delayMs: number } | { finish: true };
const scope = self as unknown as { postMessage(m: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<Message>) => void) | null };
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const gif = GIFEncoder();
let canvas: OffscreenCanvas | null = null, g: OffscreenCanvasRenderingContext2D, previous: Uint32Array | null = null;

/** 每帧单独取色并加轻微有序抖动；与上一帧相同的像素写成透明，体积明显更小 */
function add(frame: VideoFrame, delay: number): void {
  const width = frame.displayWidth, height = frame.displayHeight;
  if (!canvas) { canvas = new OffscreenCanvas(width, height); g = canvas.getContext('2d', { willReadFrequently: true })!; }
  g.drawImage(frame, 0, 0);
  frame.close();
  const { data } = g.getImageData(0, 0, width, height), pixels = new Uint32Array(data.buffer), original = pixels.slice();
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) { const d = (BAYER[(y & 3) * 4 + (x & 3)]! - 7.5) * 0.8; data[i] = data[i]! + d; data[i + 1] = data[i + 1]! + d; data[i + 2] = data[i + 2]! + d; }
  const palette = quantize(data, 255, { format: 'rgb565' }), index = applyPalette(data, palette, 'rgb565'), transparentIndex = palette.length;
  palette.push([0, 0, 0]);
  if (previous) for (let i = 0; i < index.length; i++) if (original[i] === previous[i]) index[i] = transparentIndex;
  gif.writeFrame(index, width, height, { palette, delay, transparent: previous !== null, transparentIndex, dispose: 1, repeat: 0 });
  previous = original;
}
scope.onmessage = ({ data }) => {
  if ('finish' in data) { gif.finish(); const bytes = gif.bytes(); scope.postMessage({ bytes }, [bytes.buffer as ArrayBuffer]); return; }
  add(data.frame, data.delayMs);
  scope.postMessage({ done: true });
};
