import type { Point } from './geometry.ts';

/**
 * 与模型无关的人脸关键点。检测方把模型输出换算为这一布局，渲染方只认这一布局。
 * 每个部位是一圈（或一条）按顺序排列的点，左右均指画面上的左右，不是人物自己的左右。
 */
export const FACE_PARTS = {
  /** 脸部轮廓，从额头正中起顺时针一圈；第 18 点为下巴尖 */
  oval: [0, 36],
  /** 眼眶，从外眼角起沿上眼睑到内眼角，再沿下眼睑返回；第 8 点为内眼角 */
  leftEye: [36, 16], rightEye: [52, 16],
  /** 眉毛，从外侧到内侧：先上缘 5 点，再下缘 5 点 */
  leftBrow: [68, 10], rightBrow: [78, 10],
  /** 嘴唇外圈、内圈，从画面左侧嘴角起沿上唇到右侧嘴角，再沿下唇返回；第 10 点为右侧嘴角 */
  lipsOuter: [88, 20], lipsInner: [108, 20],
  /** 鼻梁顶、鼻尖、鼻底、左鼻翼、右鼻翼 */
  nose: [128, 5],
  /** 虹膜中心：左、右 */
  irises: [133, 2],
} as const satisfies Record<string, readonly [start: number, count: number]>;
export type FacePart = keyof typeof FACE_PARTS;
export const FACE_POINT_COUNT = 135;
export const MAX_FACES = 5;

export interface Face {
  /** 依次为 x0,y0,x1,y1…，归一化到素材显示画面 0..1；长度为 FACE_POINT_COUNT * 2 */
  points: Float32Array;
  /** 检测把握 0..1；渲染方应按它淡入淡出效果，避免检测边缘闪烁 */
  confidence: number;
}
export const facePoint = (face: Face, part: FacePart, index: number): Point => {
  const i = FACE_PARTS[part][0] + index;
  return { x: face.points[i * 2]!, y: face.points[i * 2 + 1]! };
};
/** 某部位的点，经 map 换算到别的坐标系（如 sourceToPicture） */
export const facePartPoints = (face: Face, part: FacePart, map: (p: Point) => Point = (p) => p): Point[] =>
  Array.from({ length: FACE_PARTS[part][1] }, (_, i) => map(facePoint(face, part, i)));

/** MediaPipe FaceMesh（468 或 478 点）中对应上述布局的点序号。没有虹膜点的模型用眼眶中心代替，见 faceFromMesh */
const MESH: readonly number[] = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
  33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7,
  263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249,
  70, 63, 105, 66, 107, 46, 53, 52, 65, 55,
  300, 293, 334, 296, 336, 276, 283, 282, 295, 285,
  61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146,
  78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95,
  168, 1, 2, 98, 327,
];
/** 把 FaceMesh 拓扑的网格点（归一化 0..1）换算为统一布局。人物侧脸时左右仍以画面为准 */
export function faceFromMesh(mesh: ArrayLike<{ x: number; y: number }>, confidence = 1): Face {
  const points = new Float32Array(FACE_POINT_COUNT * 2);
  const put = (i: number, p: { x: number; y: number }) => { points[i * 2] = p.x; points[i * 2 + 1] = p.y; };
  MESH.forEach((n, i) => put(i, mesh[n]!));
  const middle = ([start, count]: readonly [number, number]) => { let x = 0, y = 0; for (let i = start; i < start + count; i++) { x += points[i * 2]!; y += points[i * 2 + 1]!; } return { x: x / count, y: y / count }; };
  // 虹膜中心：468 为画面左眼，473 为画面右眼
  put(133, mesh.length >= 478 ? mesh[468]! : middle(FACE_PARTS.leftEye));
  put(134, mesh.length >= 478 ? mesh[473]! : middle(FACE_PARTS.rightEye));
  return { points, confidence };
}
