/** 原地基 2 FFT，长度须为 2 的幂 */
export class Fft {
  readonly size: number;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly reversed: Uint32Array;
  constructor(size: number) {
    this.size = size;
    this.cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.sin = Float32Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
    const bits = Math.log2(size);
    this.reversed = Uint32Array.from({ length: size }, (_, i) => { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); return r; });
  }
  transform(re: Float32Array, im: Float32Array): void {
    const { size, cos, sin, reversed } = this;
    for (let i = 0; i < size; i++) { const j = reversed[i]!; if (j > i) { const a = re[i]!, b = im[i]!; re[i] = re[j]!; im[i] = im[j]!; re[j] = a; im[j] = b; } }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1, step = size / len;
      for (let i = 0; i < size; i += len) for (let k = 0; k < half; k++) {
        const c = cos[k * step]!, s = sin[k * step]!, a = i + k, b = a + half;
        const x = re[b]! * c + im[b]! * s, y = im[b]! * c - re[b]! * s;
        re[b] = re[a]! - x; im[b] = im[a]! - y; re[a] = re[a]! + x; im[a] = im[a]! + y;
      }
    }
  }
}
