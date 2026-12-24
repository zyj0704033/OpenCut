/** 边长固定为 2 的幂的二维 FFT，就地计算。实部虚部分开存放 */
export class Fft2 {
  readonly size: number;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly reverse: Uint16Array;
  constructor(size: number) {
    this.size = size;
    this.cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.sin = Float32Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
    const bits = Math.log2(size);
    this.reverse = Uint16Array.from({ length: size }, (_, i) => { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); return r; });
  }
  private line(re: Float32Array, im: Float32Array, start: number, stride: number, sign: number): void {
    const { size, reverse, cos, sin } = this;
    for (let i = 0; i < size; i++) { const j = reverse[i]!; if (j > i) { const a = start + i * stride, b = start + j * stride, r = re[a]!, m = im[a]!; re[a] = re[b]!; im[a] = im[b]!; re[b] = r; im[b] = m; } }
    for (let half = 1, step = size / 2; half < size; half *= 2, step /= 2) for (let k = 0; k < half; k++) {
      const c = cos[k * step]!, s = sin[k * step]! * sign;
      for (let i = k; i < size; i += half * 2) {
        const a = start + i * stride, b = a + half * stride, r = re[b]! * c - im[b]! * s, m = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - r; im[b] = im[a]! - m; re[a]! += r; im[a]! += m;
      }
    }
  }
  forward(re: Float32Array, im: Float32Array): void { for (let i = 0; i < this.size; i++) this.line(re, im, i * this.size, 1, -1); for (let i = 0; i < this.size; i++) this.line(re, im, i, this.size, -1); }
  inverse(re: Float32Array, im: Float32Array): void {
    for (let i = 0; i < this.size; i++) this.line(re, im, i * this.size, 1, 1);
    for (let i = 0; i < this.size; i++) this.line(re, im, i, this.size, 1);
    const n = this.size ** 2;
    for (let i = 0; i < re.length; i++) { re[i]! /= n; im[i]! /= n; }
  }
}
