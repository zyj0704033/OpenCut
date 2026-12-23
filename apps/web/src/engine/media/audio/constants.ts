/** 全部混音与播放统一采样率；时间线毫秒与采样点之间是整数倍关系 */
export const RATE = 48000;
export const PER_MS = RATE / 1000;
export type Stereo = [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
export const stereo = (n: number): Stereo => [new Float32Array(n), new Float32Array(n)];

/** 可随机读取的声音。位置为 48k 采样点，超出范围处为静音 */
export interface SoundReader {
  /** 保证 [from, to) 随后可同步读取 */
  ensure(from: number, to: number): Promise<void>;
  /** 读 n 个采样写到 out 的 at 处（覆盖） */
  read(position: number, n: number, out: Stereo, at: number): void;
}
