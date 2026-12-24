import type { CameraAnalyzer } from '@/contracts';

/** 镜头运动分析（媒体区实现）。接口与要求见 contracts/motion.ts；返回 null 表示画面无法分析 */
export const createCameraAnalyzer = (): CameraAnalyzer => ({ analyze: async () => null });
