import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static') as string;
const ffprobe = (require('ffprobe-static') as { path: string }).path;
const run = promisify(execFile);

export interface StreamInfo { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; nb_read_frames?: string; duration?: string; sample_rate?: string; channels?: number }
/** ffprobe 读取成片信息；会完整数帧 */
export async function probeFile(path: string): Promise<{ streams: StreamInfo[]; durationMs: number; video?: StreamInfo; audio?: StreamInfo }> {
  const { stdout } = await run(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', path], { maxBuffer: 1 << 26 });
  const j = JSON.parse(stdout) as { streams: StreamInfo[]; format: { duration: string } };
  const video = j.streams.find((s) => s.codec_type === 'video'), audio = j.streams.find((s) => s.codec_type === 'audio');
  return { streams: j.streams, durationMs: Math.round(Number(j.format.duration) * 1000), ...(video ? { video } : {}), ...(audio ? { audio } : {}) };
}
/** 解出第 n 帧的 RGB 像素 */
export async function extractFrame(path: string, n: number): Promise<{ width: number; height: number; at(x: number, y: number): [number, number, number] }> {
  const { video } = await probeFile(path);
  const width = video!.width!, height = video!.height!;
  const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', path, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
  return { width, height, at(x, y) { const i = (Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))) * 3; return [stdout[i]!, stdout[i + 1]!, stdout[i + 2]!]; } };
}
/** 成片第 n 帧分成 cols×rows 格，每格为区域平均色（RGB 依次排列） */
export async function frameCells(path: string, n: number, cols: number, rows: number): Promise<number[]> {
  const { width, height, at } = await extractFrame(path, n), sum = new Float64Array(cols * rows * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cell = (Math.floor((y * rows) / height) * cols + Math.floor((x * cols) / width)) * 4;
    at((x + 0.5) / width, (y + 0.5) / height).forEach((v, k) => { sum[cell + k]! += v; }); sum[cell + 3]!++;
  }
  return Array.from({ length: cols * rows * 3 }, (_, i) => sum[Math.floor(i / 3) * 4 + (i % 3)]! / sum[Math.floor(i / 3) * 4 + 3]!);
}
/** 从成片第 n 帧的底部条码读出素材帧号 */
export async function readFrameNumber(path: string, n: number): Promise<number> {
  const frame = await extractFrame(path, n);
  let value = 0;
  for (let k = 0; k < 12; k++) if (frame.at((k + 0.5) / 12, 0.95)[1] > 128) value |= 1 << k;
  return value;
}
/** 解码为单声道 PCM */
export async function extractAudio(path: string, sampleRate = 48000): Promise<Float32Array> {
  const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
}
/** 某段时间的均方根响度 */
export function rms(samples: Float32Array, sampleRate: number, fromMs: number, toMs: number): number {
  const a = Math.round((fromMs / 1000) * sampleRate), b = Math.min(samples.length, Math.round((toMs / 1000) * sampleRate));
  let sum = 0;
  for (let i = a; i < b; i++) sum += samples[i]! ** 2;
  return Math.sqrt(sum / Math.max(1, b - a));
}
