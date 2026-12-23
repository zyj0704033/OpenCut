import { stereo, type Stereo } from './constants.ts';

const LOOK = 240, CEILING = 0.985, RELEASE = 1 - Math.exp(-1 / (48000 * 0.08));

/** 前瞻限幅：未超过上限时逐位原样通过，超过时提前 5ms 平滑压低，不产生削波 */
export class Limiter {
  static readonly LATENCY = LOOK;
  private held: Stereo = stereo(LOOK);
  /** 已持有采样各自需要的增益 */
  private need = new Float32Array(LOOK).fill(1);
  private release = 1;
  private smooth = new Float32Array(LOOK).fill(1); private at = 0;
  private active = 0;
  /** 输入 n 个采样，输出比输入晚 LATENCY 的 n 个采样 */
  process(input: Stereo): Stereo {
    const n = input[0].length, signal = this.held.map((h, c) => { const x = new Float32Array(LOOK + n); x.set(h); x.set(input[c as 0 | 1], LOOK); return x; }) as Stereo;
    const need = new Float32Array(LOOK + n);
    need.set(this.need);
    let quiet = this.active === 0;
    for (let i = 0; i < n; i++) { const p = Math.max(Math.abs(input[0][i]!), Math.abs(input[1][i]!)), g = p > CEILING ? CEILING / p : 1; need[LOOK + i] = g; if (g < 1) quiet = false; }
    if (quiet) for (let i = 0; i < LOOK; i++) if (need[i]! < 1) { quiet = false; break; }
    this.held = [signal[0].slice(n), signal[1].slice(n)]; this.need = need.slice(n);
    const out: Stereo = [signal[0].slice(0, n), signal[1].slice(0, n)];
    if (quiet) return out;
    // 滑动最小值用单调队列，再按窗口平均得到线性起音
    const deque: number[] = [];
    let head = 0, sum = this.smooth.reduce((a, b) => a + b, 0);
    for (let i = 0; i < LOOK; i++) { while (deque.length > head && need[deque[deque.length - 1]!]! >= need[i]!) deque.pop(); deque.push(i); }
    for (let i = 0; i < n; i++) {
      const j = i + LOOK;
      while (deque.length > head && need[deque[deque.length - 1]!]! >= need[j]!) deque.pop();
      deque.push(j);
      while (deque[head]! < i) head++;
      const wanted = need[deque[head]!]!;
      this.release = wanted < this.release ? wanted : this.release + (1 - this.release) * RELEASE;
      if (this.release > 0.99999) this.release = 1;
      sum += this.release - this.smooth[this.at]!;
      this.smooth[this.at] = this.release; this.at = (this.at + 1) % LOOK;
      const g = Math.min(1, sum / LOOK, need[i]!);
      out[0][i]! *= g; out[1][i]! *= g;
    }
    this.active = this.release === 1 && this.smooth.every((g) => g === 1) ? 0 : 1;
    return out;
  }
}
