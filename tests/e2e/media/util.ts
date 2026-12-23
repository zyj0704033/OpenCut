import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { Page, TestInfo } from '@playwright/test';
import type { ExportOptions } from '../../../apps/web/src/contracts/media.ts';
import type { AppDriver } from '../../support/app.ts';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static') as string;
const run = promisify(execFile);

/** 一次读出成片所有帧的素材帧号与是否闪白 */
export async function readFrames(path: string): Promise<{ code: number; flash: boolean }[]> {
  const read = async (filter: string, size: number) => {
    const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', path, '-fps_mode', 'passthrough', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
    return Array.from({ length: stdout.length / size }, (_, i) => stdout.subarray(i * size, (i + 1) * size));
  };
  const [codes, sides] = await Promise.all([read('crop=iw:ih*0.03:0:ih*0.935,scale=12:1:flags=area', 12), read('crop=iw*0.03:ih*0.1:iw*0.01:ih*0.45,scale=1:1:flags=area', 1)]);
  return codes.map((c, i) => ({ code: c.reduce((n, v, k) => (v > 128 ? n | (1 << k) : n), 0), flash: sides[i]![0]! > 190 }));
}
/** 声音从静音变为有声的时刻（毫秒） */
export function onsets(samples: Float32Array, sampleRate = 48000, level = 0.06): number[] {
  const out: number[] = [];
  let quiet = sampleRate;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) > level) { if (quiet > sampleRate * 0.03) out.push((i / sampleRate) * 1000); quiet = 0; } else quiet++;
  }
  return out;
}
/** 画面开始闪白的时刻（毫秒） */
export const flashes = (frames: { flash: boolean }[], fps: number): number[] => frames.flatMap((f, i) => (f.flash && !frames[i - 1]?.flash ? [(i * 1000) / fps] : []));

/** 用应用自己的导出器导出并保存到测试目录 */
export async function exportFile(app: AppDriver, info: TestInfo, options: Partial<ExportOptions> = {}): Promise<{ path: string; result: Record<string, unknown>; progress: { phase: string; ratio: number }[] }> {
  const { page } = app, download = page.waitForEvent('download', { timeout: 280_000 });
  const { result, progress } = await page.evaluate(async (o) => {
    const seen: { phase: string; ratio: number }[] = [];
    const { blob, ...rest } = await window.opencut.services().media.exporter.run(window.opencut.draft(), { name: '成片', format: 'mp4', width: 320, height: 180, fps: 30, videoCodec: 'h264', videoBitrate: 2_000_000, audioBitrate: 192_000, ...o }, { onProgress: ({ phase, ratio }) => seen.push({ phase, ratio }) });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = rest.fileName; a.click();
    return { result: rest as Record<string, unknown>, progress: seen };
  }, options);
  const file = await download, path = info.outputPath(file.suggestedFilename());
  await file.saveAs(path);
  return { path, result, progress };
}
/** 用独立取帧器依次读取若干素材时刻的帧号。直接读解码结果的亮度平面，不经过渲染 */
export function decodeCodes(page: Page, assetId: string, timesMs: number[]): Promise<(number | null)[]> {
  return page.evaluate(async ({ id, times }) => {
    const source = window.opencut.services().media.createFrameSource(), asset = window.opencut.draft().assets[id]!, out: (number | null)[] = [];
    for (const sourceMs of times) {
      const f = await source.getFrame({ asset, sourceMs, stream: 'test' });
      if (!f) { out.push(null); continue; }
      const frame = f.source as VideoFrame, data = new Uint8Array(frame.allocationSize()), [plane] = await frame.copyTo(data), { width, height } = frame.visibleRect!;
      let n = 0;
      for (let k = 0; k < 12; k++) {
        const along = (k + 0.5) / 12, [x, y] = f.rotation === 90 ? [0.95, 1 - along] : [along, 0.95];
        if (data[plane!.offset + Math.floor(y * height) * plane!.stride + Math.floor(x * width)]! > 128) n |= 1 << k;
      }
      out.push(n);
    }
    source.dispose();
    return out;
  }, { id: assetId, times: timesMs });
}
/** 离线混音，返回左右声道 */
export async function mixdown(page: Page, range: { fromMs?: number; toMs?: number } = {}): Promise<[Float32Array, Float32Array]> {
  const parts = await page.evaluate(async (r) => {
    const { channels } = await window.opencut.services().media.renderAudio(window.opencut.draft(), r), out: string[] = [];
    for (const c of channels) { const b = new Uint8Array(c.buffer, c.byteOffset, c.byteLength); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); out.push(btoa(s)); }
    return out;
  }, range);
  return parts.map((s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }) as [Float32Array, Float32Array];
}
