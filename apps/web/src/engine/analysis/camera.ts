import { encodeCamera } from '@opencut/core';
import type { CameraAnalyzer, MotionData } from '@/contracts';
import { MotionSession, fitSize, gridOf } from './feed.ts';

/** 分析图长边。角点定位精确到百分之几像素，再大只会更慢 */
const LONG_SIDE = 480;
/** 同一素材同一范围本次打开期间不重复分析：关掉再打开防抖、撤销重做都立即得到结果 */
const done = new Map<string, MotionData>();

export const createCameraAnalyzer = (): CameraAnalyzer => ({
  async analyze(asset, { startMs, endMs }, { signal, onProgress } = {}) {
    signal?.throwIfAborted();
    const grid = gridOf(asset, startMs, endMs), key = `${JSON.stringify(asset.source)}|${grid.first}|${grid.count}|${grid.stepMs}`, known = done.get(key);
    if (known) { onProgress?.(1); return known; }
    if (asset.type !== 'video' || grid.count < 2) return null;
    const session = new MotionSession(asset, grid, signal);
    try {
      let result: Extract<Parameters<typeof session.onMessage>[0], { type: 'camera' }> | null = null, taken = 0;
      session.onMessage = (m) => { if (m.type === 'camera') result = m; else if (m.type === 'taken') onProgress?.((++taken / grid.count) * 0.99); };
      session.send({ type: 'camera', ...fitSize(asset, LONG_SIDE) });
      for (let i = 0; i < grid.count; i++) await session.frame(grid.first + i);
      await session.settled();
      session.send({ type: 'finish' });
      await session.until(() => result !== null);
      const found = result!.result;
      if (!found) return null;
      const at = grid.first * grid.stepMs, data = encodeCamera(found.steps, { startMs: at, stepMs: grid.stepMs, cutsMs: found.cuts.map((i) => Math.round(at + i * grid.stepMs)) });
      done.set(key, data);
      if (done.size > 24) done.delete(done.keys().next().value!);
      onProgress?.(1);
      return data;
    } finally { session.close(); }
  },
});
