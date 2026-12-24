import type { FaceProvider } from '@/contracts';

/** 人脸关键点（智能区实现）。接口与要求见 contracts/motion.ts；空数组表示画面中没有人脸 */
export const faces: FaceProvider = { getFaces: async () => [], peekFaces: () => [] };
