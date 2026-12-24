import { encodeObject } from '@opencut/core';
import type { ObjectTracker, TargetBox, TrackResult } from '@/contracts';
import { MotionSession, fitSize, gridOf } from './feed.ts';
import { assemble, type Sample } from './lib/route.ts';

/** 倒着跟踪时分段解码：视频只能从关键帧往后解，逐帧倒退要反复重来 */
const CHUNK = 24;
/** 连续这么久看不到目标就停止，不再浪费时间 */
const GIVE_UP_MS = 1500;

export const tracker: ObjectTracker = {
  async track({ asset, atMs, box, startMs, endMs }, { signal, onProgress, onSample } = {}): Promise<TrackResult | null> {
    signal?.throwIfAborted();
    if (asset.type !== 'video') return null;
    const grid = gridOf(asset, startMs, endMs), last = grid.first + grid.count - 1, origin = Math.min(last, Math.max(grid.first, gridOf(asset, atMs, atMs + 1).first));
    const long = Math.max(asset.width || 1280, asset.height || 720), side = Math.sqrt(Math.max(1, box.width * (asset.width || 1280) * box.height * (asset.height || 720)));
    // 让目标在分析图上约 80 像素见方：足够精确，又不浪费
    const size = fitSize(asset, Math.min(1280, Math.max(320, (long * 80) / side)));
    const session = new MotionSession(asset, grid, signal), samples = new Map<number, Sample>();
    const toBox = (s: Sample): TargetBox => ({ x: s.x, y: s.y, width: s.width, height: s.height, rotation: s.rotation });
    try {
      let blind = 0, handled = 0;
      session.onMessage = (m) => {
        if (m.type !== 'step' || !m.pose || (m.index === origin && samples.has(origin))) return;
        const s: Sample = { x: (m.pose.x + 0.5) / size.width, y: (m.pose.y + 0.5) / size.height, width: m.pose.width / size.width, height: m.pose.height / size.height, rotation: m.pose.rotation, score: m.score };
        samples.set(m.index, s); handled++;
        blind = m.score > 0 ? 0 : blind + 1;
        onProgress?.(Math.min(0.99, handled / grid.count));
        if (m.score > 0) onSample?.(m.index * grid.stepMs, toBox(s));
      };
      const limit = Math.ceil(GIVE_UP_MS / grid.stepMs);
      session.send({ type: 'track', ...size, pose: { x: box.x * size.width - 0.5, y: box.y * size.height - 0.5, width: box.width * size.width, height: box.height * size.height, rotation: box.rotation ?? 0 } });
      for (let i = origin; i <= last && blind < limit; i++) await session.frame(i);
      await session.settled();
      blind = 0;
      for (let end = origin; end > grid.first && blind < limit; end -= CHUNK) {
        const from = Math.max(grid.first, end - CHUNK);
        session.jump();
        for (let i = from; i < end; i++) await session.frame(i, true);
        session.send({ type: 'reverse' });
        await session.settled();
      }
      const route = assemble(samples, { origin, first: grid.first, last, stepMs: grid.stepMs });
      if (!route) return null;
      onProgress?.(1);
      return { ...encodeObject(route.samples, { startMs: route.first * grid.stepMs, stepMs: grid.stepMs }), lost: route.lost };
    } finally { session.close(); }
  },
};
