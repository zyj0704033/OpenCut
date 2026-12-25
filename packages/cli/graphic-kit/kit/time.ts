import { Easing, useCurrentFrame, useVideoConfig } from 'remotion';
import { clamp, lerp } from './math.ts';

export type Ease = (t: number) => number;
export const ease = {
  linear: (t: number) => t,
  /** 入场首选：立刻到位，长长地停稳 */
  out: Easing.bezier(0.16, 1, 0.3, 1),
  /** 退场：慢慢起步，干脆离开 */
  in: Easing.bezier(0.6, 0, 0.85, 0.2),
  /** 从一处移到另一处 */
  inOut: Easing.bezier(0.7, 0, 0.2, 1),
  /** 遮罩、色块划过 */
  wipe: Easing.bezier(0.8, 0, 0.1, 1),
} satisfies Record<string, Ease>;

/** 一个字或词，以及它在本片段里开始说出的时刻 */
export interface Word { text: string; ms: number }

/**
 * 本片段的时钟，全部以毫秒计：
 *   const c = useClock();
 *   const p = c.at(growAtMs, 700);        // growAtMs 起 700ms 内 0 → 1
 *   const s = c.spring(hitMs);            // 略微过冲后停在 1
 *   const out = c.exit(400);              // 片段最后 400ms 内 0 → 1
 */
export function useClock() {
  const frame = useCurrentFrame(), { fps, durationInFrames } = useVideoConfig();
  const ms = (frame / fps) * 1000, durationMs = (durationInFrames / fps) * 1000;
  const at = (fromMs: number, durMs = 600, easing: Ease = ease.out) => easing(clamp((ms - fromMs) / Math.max(1, durMs)));
  return {
    ms, frame, fps, durationMs, at,
    /** 弹性：bounce 0 不过冲，0.3 明显弹一下；settleMs 约为停稳所需时间 */
    spring(fromMs: number, { bounce = 0.15, settleMs = 650 }: { bounce?: number; settleMs?: number } = {}): number {
      const t = Math.max(0, ms - fromMs) / settleMs; if (t <= 0) return 0;
      const z = clamp(1 - bounce, 0.2, 0.999), w = 6.2 / z, d = w * Math.sqrt(1 - z * z);
      return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + ((z * w) / d) * Math.sin(d * t));
    },
    /** 重音：动作在 hitMs 这一刻正好到位，提前起步。盖章、砸下、色块划到底用它 */
    hit: (hitMs: number, durMs = 200, easing: Ease = ease.in) => easing(clamp((ms - hitMs + durMs) / durMs)),
    /** 退场进度，默认在片段结束时走完；staggerMs 让各元素先后离开 */
    exit: (durMs = 420, staggerMs = 0, easing: Ease = ease.in) => easing(clamp((ms - (durationMs - durMs - staggerMs - 1000 / fps)) / durMs)),
    /** 停留时缓慢、不重复的游移，返回 -1..1。幅度自己乘，画面短边的 0.3% 就够 */
    drift: (seed = 0, periodMs = 5200) => { const t = (ms / periodMs) * Math.PI * 2; return (Math.sin(t + seed * 1.7) + 0.6 * Math.sin(t * 0.618 + seed * 4.1)) / 1.6; },
    /** 拍点上为 1，随后衰减到 0。beats 为本片段内的毫秒 */
    beat: (beats: readonly number[], decayMs = 260) => { let last = -Infinity; for (const b of beats) if (b <= ms + 1) last = Math.max(last, b); return Math.exp(-(ms - last) / (decayMs / 3)); },
    /** 各个词的入场进度，提前 leadMs 起步，读起来才像同时出现 */
    words: (words: readonly Word[], durMs = 420, leadMs = 70, easing: Ease = ease.out) => words.map((w) => at(w.ms - leadMs, durMs, easing)),
  };
}
export type Clock = ReturnType<typeof useClock>;

/** 整组词平移，让第一个词落在 startMs。startMs 开放成 time 类参数，剪辑变动后整句能一起重新对齐 */
export const retime = (words: readonly Word[], startMs: number): Word[] => words.map((w) => ({ ...w, ms: w.ms - words[0]!.ms + startMs }));
/** 只有整句时刻时，按字数估算每个字的时刻。有逐词时间就不要用它 */
export function spread(text: string, fromMs: number, toMs: number): Word[] {
  const chars = [...text]; return chars.map((t, i) => ({ text: t, ms: Math.round(lerp(fromMs, toMs, i / chars.length)) }));
}
