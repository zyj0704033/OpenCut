/** 预览清晰度档位：边长占正常尺寸的比例 */
export const PREVIEW_SCALES = [1, 0.75, 0.5, 0.35, 0.25] as const;
const WINDOW = 12, MIN_DRAWS = 3, MIN_SPAN = 350, WARMUP = 2;
const HOLD = 3000, MAX_HOLD = 60_000;

/**
 * 播放时按机器负担调节预览清晰度：先降清晰度，尽量不丢帧；有余力时再试着升回。
 *
 * 显卡忙不过来时，浏览器会推迟下一次动画帧，因此「画完一帧到下一次动画帧的间隔」就是真实开销，
 * 早在丢帧之前便会变长。升档可能再次吃力，失败后加倍延长下次尝试的间隔，避免来回跳变。
 * 降了档间隔却没有缩短，说明瓶颈不在画面大小（例如省电模式把刷新率限制在 30Hz），便恢复原来的清晰度。
 */
export class PreviewQuality {
  private level = 0;
  private gaps: number[] = [];
  private span = 0; private skip = WARMUP;
  private steady = 0; private hold = HOLD; private raisedAt = -Infinity;
  /** 上次降档前的档位与间隔，用于判断降档是否有用 */
  private trial: { level: number; gap: number } | null = null;
  /** 屏幕刷新间隔，取见过的最短间隔 */
  private refresh = 1000 / 60;
  get scale(): number { return PREVIEW_SCALES[this.level]!; }

  /** 开始播放或从卡顿恢复：之前的测量作废，档位保留 */
  restart(): void { this.gaps = []; this.span = 0; this.skip = WARMUP; this.steady = 0; }
  /** gap：画完一帧到下一次动画帧的毫秒数；period：每帧应占的毫秒数；now：当前时刻。档位变化时返回 true */
  report(gap: number, period: number, now: number): boolean {
    if (gap > 4) this.refresh = Math.min(this.refresh, Math.max(6.9, gap));
    // 刚换分辨率的头几帧要重建缓冲、重画文字，不作数
    if (this.skip > 0) { this.skip--; return false; }
    this.gaps.push(gap); this.span += gap;
    if (this.gaps.length > WINDOW) this.span -= this.gaps.shift()!;
    // 每帧占去大半时间就已接近丢帧；屏幕刷新率不高于草稿帧率时以刷新间隔为准
    const limit = Math.max(period * 0.75, this.refresh * 1.35), slow = this.gaps.filter((g) => g > limit).length / this.gaps.length;
    const typical = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1]!, measured = this.gaps.length === WINDOW || (this.gaps.length >= MIN_DRAWS && this.span >= MIN_SPAN);
    if (measured && this.trial) {
      const { level, gap: before } = this.trial;
      this.trial = null;
      if (slow >= 0.6 && typical > before * 0.9) { this.refresh = typical; return this.change(level); }
    }
    if (measured && slow >= 0.6 && this.level < PREVIEW_SCALES.length - 1) {
      this.trial = { level: this.level, gap: typical };
      let next = this.level + 1;
      // 刚升上来就吃力：退回原档，以后少试；否则按画面面积与耗时成正比估算该降到哪一档
      if (now - this.raisedAt < 4000) this.hold = Math.min(MAX_HOLD, this.hold * 2);
      else {
        const target = this.scale * Math.sqrt((limit * 0.8) / typical);
        while (next < PREVIEW_SCALES.length - 1 && PREVIEW_SCALES[next]! > target) next++;
      }
      return this.change(next);
    }
    this.steady = slow > 0.2 ? 0 : this.steady + gap;
    if (this.level > 0 && this.steady >= this.hold) { this.raisedAt = now; return this.change(this.level - 1); }
    return false;
  }
  private change(level: number): boolean { this.level = level; this.restart(); return true; }
}
