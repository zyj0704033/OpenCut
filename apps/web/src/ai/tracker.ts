import type { ObjectTracker } from '@/contracts';

/** 目标跟踪（智能区实现）。接口与要求见 contracts/motion.ts；返回 null 表示跟不上目标 */
export const tracker: ObjectTracker = { track: async () => null };
