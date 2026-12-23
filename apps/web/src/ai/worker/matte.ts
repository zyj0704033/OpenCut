import type { AiParams, AiResult } from './protocol.ts';
import { hasGpu, ort, type Runtime } from './runtime.ts';

let canvas: OffscreenCanvas | null = null;
function pixels(image: ImageBitmap, width: number, height: number): Uint8ClampedArray {
  canvas ??= new OffscreenCanvas(1, 1);
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, width, height);
  return g.getImageData(0, 0, width, height).data;
}
/** RGBA → 规范化后的 NCHW 张量 */
function toTensor(rgba: Uint8ClampedArray, width: number, height: number, mean: readonly number[], std: readonly number[]): ort.Tensor {
  const n = width * height, data = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) { const m = mean[c]!, s = 1 / (std[c]! * 255), o = c * n; for (let i = 0; i < n; i++) data[o + i] = rgba[i * 4 + c]! * s - m / std[c]!; }
  return new ort.Tensor('float32', data, [1, 3, height, width]);
}

export async function matte(rt: Runtime, { image, target }: AiParams<'matte'>): Promise<AiResult<'matte'>> {
  // 主体模型只接受固定的 320 方形输入；人像模型接受 32 的倍数，由调用方按此缩放
  const [w, h] = target === 'foreground' ? [320, 320] : [image.width, image.height];
  const rgba = pixels(image, w, h);
  image.close();
  const input = target === 'foreground' ? toTensor(rgba, w, h, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) : toTensor(rgba, w, h, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  const infer = async (session: ort.InferenceSession): Promise<Float32Array> => {
    const output = (await session.run({ [session.inputNames[0]!]: input }))[session.outputNames[0]!]!, data = (await output.getData()) as Float32Array;
    output.dispose();
    if (!Number.isFinite(data[data.length >> 1])) throw new Error('模型输出无效');
    return data;
  };
  let values: Float32Array;
  // 个别显卡驱动能载入模型却算不出正确结果
  try { values = await infer(await rt.session(target, true)); } catch (e) { if (!(await hasGpu())) throw e; values = await infer(await rt.sessionOnCpu(target)); }
  const mask = new Uint8Array(w * h);
  if (target === 'foreground') {
    // 主体模型输出未校准：拉伸到满幅；整体响应很弱表示画面没有明确主体
    let min = Infinity, max = -Infinity;
    for (const v of values) { if (v < min) min = v; if (v > max) max = v; }
    const scale = max - min > 1e-4 && max > 0.1 ? 1 / (max - min) : 0;
    for (let i = 0; i < mask.length; i++) mask[i] = Math.round(Math.max(0, Math.min(1, (values[i]! - min) * scale)) * 255);
  } else for (let i = 0; i < mask.length; i++) mask[i] = Math.round(Math.max(0, Math.min(1, values[i]!)) * 255);
  input.dispose();
  return { mask, width: w, height: h };
}
