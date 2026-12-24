import { MAX_FACES, facePartPoints, facePoint, sourceToPicture, type Beauty, type Crop, type Face, type FacePart, type Flip, type FrameShift, type Point, type Size } from '@opencut/core';
import type { Device, Target, Uniforms } from './device.ts';
import { COMMON, HEAD } from './glsl.ts';

/** 换算到片段画面像素坐标的一张脸。axis 为从眉心指向下巴的单位向量 */
export interface PictureFace { center: Point; axis: Point; width: number; height: number; confidence: number; points(part: FacePart): Point[]; at(part: FacePart, index: number): Point }
/** 形变的一个作用点：半径内的画面平移 (dx, dy) 并放大 zoom（占比），向外平滑衰减到零 */
export interface Pull { x: number; y: number; radius: number; dx: number; dy: number; zoom: number }
export const MAX_PULLS = 72;

const mean = (list: readonly Point[]): Point => ({ x: list.reduce((n, p) => n + p.x, 0) / list.length, y: list.reduce((n, p) => n + p.y, 0) / list.length });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
/** 检测刚好够格时效果减弱，避免识别边缘闪烁 */
const certainty = (c: number) => { const t = Math.min(1, Math.max(0, (c - 0.45) / 0.35)); return t * t * (3 - 2 * t); };

/** 关键点来自未处理的素材画面，套用与取样相同的防抖、裁剪、翻转 */
export function placeFaces(faces: readonly Face[], clip: { crop: Crop; flip: Flip }, source: Size, shift: FrameShift | null, picture: Size): PictureFace[] {
  const map = (p: Point): Point => { const q = sourceToPicture(p, clip, source, shift); return { x: (q.x + 0.5) * picture.width, y: (q.y + 0.5) * picture.height }; };
  return faces.slice(0, MAX_FACES).map((face) => {
    const at = (part: FacePart, i: number) => map(facePoint(face, part, i)), points = (part: FacePart) => facePartPoints(face, part, map);
    const top = at('oval', 0), chin = at('oval', 18), height = distance(top, chin), width = distance(at('oval', 9), at('oval', 27));
    return { center: mean(points('oval')), axis: { x: (chin.x - top.x) / Math.max(1e-6, height), y: (chin.y - top.y) / Math.max(1e-6, height) }, width, height, confidence: certainty(face.confidence), points, at };
  }).filter((f) => f.confidence > 0 && f.width > 6 && f.center.x > -f.width && f.center.y > -f.height && f.center.x < picture.width + f.width && f.center.y < picture.height + f.height);
}

/** 各项强度为 1 时的最大形变，取自然观感的上限而不是极限 */
export function facePulls(faces: readonly PictureFace[], b: Beauty): Pull[] {
  const pulls: Pull[] = [];
  for (const f of faces) {
    const k = f.confidence, { axis } = f, still = { dx: 0, dy: 0, zoom: 0 };
    if (b.slimFace) {
      const root = f.at('nose', 0);
      // 每点向中轴收，幅度与它到中轴的距离成正比：侧脸时远端本来就窄，收得也少
      for (const [index, part] of [[11, 0.55], [13, 0.9], [15, 0.8], [25, 0.55], [23, 0.9], [21, 0.8]] as const) {
        const p = f.at('oval', index), side = (p.x - root.x) * -axis.y + (p.y - root.y) * axis.x, amount = -side * part * b.slimFace * 0.13 * k;
        pulls.push({ x: p.x, y: p.y, radius: f.width * 0.42, dx: -axis.y * amount, dy: axis.x * amount, zoom: 0 });
      }
    }
    if (b.chin) {
      const p = f.at('oval', 18), d = b.chin * f.height * 0.07 * k, up = f.height * 0.07;
      // 作用中心略高于下巴尖，少牵动脖子和衣领
      pulls.push({ x: p.x - axis.x * up, y: p.y - axis.y * up, radius: f.width * 0.42, dx: axis.x * d, dy: axis.y * d, zoom: 0 });
    }
    if (b.bigEyes) for (const part of ['leftEye', 'rightEye'] as const) {
      const wide = distance(f.at(part, 0), f.at(part, 8));
      pulls.push({ ...still, ...mean(f.points(part)), radius: Math.max(wide * 1.15, f.width * 0.12), zoom: b.bigEyes * 0.3 * k });
    }
    if (b.slimNose) {
      const left = f.at('nose', 3), right = f.at('nose', 4), base = mean([left, right]), wide = distance(left, right);
      for (const p of [left, right]) pulls.push({ x: p.x, y: p.y, radius: Math.max(wide * 0.85, f.width * 0.08), dx: (base.x - p.x) * 0.34 * b.slimNose * k, dy: (base.y - p.y) * 0.34 * b.slimNose * k, zoom: 0 });
    }
    if (b.mouth) pulls.push({ ...still, ...mean(f.points('lipsOuter')), radius: Math.max(distance(f.at('lipsOuter', 0), f.at('lipsOuter', 10)) * 1.05, f.width * 0.2), zoom: b.mouth * 0.26 * k });
  }
  return pulls.slice(0, MAX_PULLS);
}

/** 把多边形画成中心到边缘的扇形，边缘内外各留一圈过渡。每顶点为 uv 与四通道 */
function polygon(out: number[], points: readonly Point[], size: Size, channel: number, value: number, grow: number, soft: number): void {
  const c = mean(points), n = points.length;
  const ring = (amount: number) => points.map((p) => { const d = Math.max(1e-3, distance(p, c)), k = (d + amount) / d; return { x: (c.x + (p.x - c.x) * k) / size.width, y: (c.y + (p.y - c.y) * k) / size.height }; });
  const reach = Math.min(...points.map((p) => distance(p, c))), inner = ring(Math.max(-reach * 0.9, grow - soft / 2)), outer = ring(grow + soft / 2);
  const put = (p: Point, v: number) => { const at = [0, 0, 0, 0]; at[channel] = v; out.push(p.x, p.y, ...at); };
  const mid = { x: c.x / size.width, y: c.y / size.height };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    put(mid, value); put(inner[i]!, value); put(inner[j]!, value);
    put(inner[i]!, value); put(outer[i]!, 0); put(outer[j]!, 0);
    put(inner[i]!, value); put(outer[j]!, 0); put(inner[j]!, value);
  }
}
const brow = (p: Point[]) => [...p.slice(0, 5), ...p.slice(5).reverse()];
/** 区域图：R 脸部皮肤，G 眼睛，B 嘴（唇 0.5、口内 1），A 不参与磨皮的五官 */
export function regionTriangles(faces: readonly PictureFace[], size: Size): Float32Array {
  const out: number[] = [];
  for (const f of faces) {
    const u = f.width, v = f.confidence;
    // 轮廓点只到额头中部，向上延伸到发际线；头发由肤色判断排除
    const oval = f.points('oval').map((p, i) => { const lift = Math.max(0, Math.cos((i / 36) * Math.PI * 2)) ** 1.5 * f.height * 0.16; return { x: p.x - f.axis.x * lift, y: p.y - f.axis.y * lift }; });
    polygon(out, oval, size, 0, v, u * 0.01, u * 0.09);
    for (const part of ['leftEye', 'rightEye'] as const) { polygon(out, f.points(part), size, 1, v, 0, u * 0.012); polygon(out, f.points(part), size, 3, 1, u * 0.022, u * 0.05); }
    for (const part of ['leftBrow', 'rightBrow'] as const) polygon(out, brow(f.points(part)), size, 3, 0.85, u * 0.01, u * 0.05);
    polygon(out, f.points('lipsOuter'), size, 2, v * 0.5, 0, u * 0.02); polygon(out, f.points('lipsOuter'), size, 3, 1, u * 0.008, u * 0.04);
    const mouth = f.points('lipsInner');
    // 闭着嘴时内圈是一条线，没有牙齿可白
    if (distance(mouth[5]!, mouth[15]!) > u * 0.025) polygon(out, mouth, size, 2, v, 0, u * 0.012);
  }
  return Float32Array.from(out);
}

const pullShader = () => `${HEAD}
uniform vec4 uPull[${MAX_PULLS * 2}]; uniform float uCount; uniform vec2 uSize;
void main() {
  vec2 p = vUv * uSize, d = vec2(0.0); int n = int(uCount + 0.5);
  for (int i = 0; i < n; i++) {
    vec4 a = uPull[i * 2]; vec2 q = p - a.xy; float r = dot(q, q) / (a.z * a.z); if (r >= 1.0) continue;
    float w = (1.0 - r) * (1.0 - r); d -= w * uPull[i * 2 + 1].xy + q * w * a.w / (1.0 + a.w);
  }
  outColor = vec4(d / uSize, 0.0, 1.0);
}`;
/** 缩小一半并在 alpha 中记下亮度平方，之后的模糊同时得到均值与方差 */
const momentShader = () => `${HEAD}${COMMON}
uniform sampler2D uTex;
void main() {
  vec2 px = 0.5 / vec2(textureSize(uTex, 0)); vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) { vec4 s = texture(uTex, vUv + px * vec2(float(i & 1) * 2.0 - 1.0, float(i >> 1) * 2.0 - 1.0)); vec3 c = s.a > 0.0 ? s.rgb / s.a : vec3(0.0); float l = luma(c); sum += vec4(c, l * l); }
  outColor = sum * 0.25;
}`;
const finishShader = (skin: boolean, shape: boolean) => () => `${HEAD}${COMMON}
uniform sampler2D uTex; uniform vec2 uSize;
${shape ? 'uniform sampler2D uField;' : ''}
${skin ? `uniform sampler2D uRegion; uniform sampler2D uMean; uniform float uFaces; uniform vec4 uFace[${MAX_FACES}]; uniform vec4 uCheek[${MAX_FACES}]; uniform vec2 uCheekSize[${MAX_FACES}];
uniform float uSmooth, uBrighten, uRosy, uEyes, uTeeth;
vec2 tone(vec3 c) { return vec2(c.r - c.g, c.g - c.b) / max(luma(c), 0.08); }
/* 与脸颊肤色的接近程度：头发、衣物、背景即使落在范围内也不受影响 */
float alike(vec3 c, vec3 skin, float strict) { vec2 d = tone(c) - tone(skin); float l = luma(c) / max(luma(skin), 0.05); return exp(-dot(d, d) * strict) * smoothstep(0.22, 0.5, l) * (1.0 - smoothstep(1.9, 2.8, l)); }
vec3 lift(vec3 c, float k) { return 1.0 - pow(1.0 - sat3(c), vec3(1.0 + k)); }` : ''}
void main() {
  vec2 uv = vUv${shape ? ' + texture(uField, vUv).xy' : ''}; vec4 src = texture(uTex, uv);
  if (src.a <= 0.0) { outColor = vec4(0.0); return; }
${skin ? `
  vec3 c = src.rgb / src.a, raw = c; vec4 region = texture(uRegion, uv), m = texture(uMean, uv); vec2 p = uv * uSize;
  float skin = 0.0, blush = 0.0, l = luma(c);
  for (int i = 0; i < int(uFaces + 0.5); i++) {
    vec4 f = uFace[i]; float r = length(p - f.xy) / f.z; if (r > 1.7) continue;
    vec3 tint = 0.5 * (texture(uMean, uCheek[i].xy / uSize).rgb + texture(uMean, uCheek[i].zw / uSize).rgb);
    // 脸内按宽松标准判断皮肤；脖子、耳朵等周边只在颜色很接近时一并处理，脸与脖子不脱节
    skin = max(skin, max(region.r * alike(m.rgb, tint, 5.0) * mix(alike(c, tint, 2.5), 1.0, 0.35), f.w * alike(m.rgb, tint, 26.0) * smoothstep(1.7, 0.95, r) * 0.85));
    vec2 a = p - uCheek[i].xy, b = p - uCheek[i].zw; blush = max(blush, f.w * (exp(-dot(a, a) / (uCheekSize[i].x * uCheekSize[i].x)) + exp(-dot(b, b) / (uCheekSize[i].y * uCheekSize[i].y))));
  }
  skin *= 1.0 - region.a;
  if (uSmooth > 0.0 && skin > 0.0) {
    // 自引导滤波：起伏小的地方（斑点、毛孔）取均值，起伏大的地方（轮廓、五官）保留；再还回一部分细节，皮肤不发塑料感
    float ml = luma(m.rgb), v = max(m.a - ml * ml, 0.0), eps = mix(0.0006, 0.0055, uSmooth), keep = v * v / (v * v + eps * eps * 2.0);
    vec3 flat_ = mix(m.rgb, c, keep); c = mix(c, flat_ + (c - flat_) * mix(0.42, 0.2, uSmooth), skin * min(1.0, uSmooth * 1.25));
  }
  c = mix(c, mix(lift(c, uBrighten * 0.62), vec3(luma(lift(c, uBrighten * 0.62))), uBrighten * 0.1), skin);
  if (uRosy > 0.0) {
    c = mix(c, c * vec3(1.015, 0.97, 0.975) + vec3(0.01, 0.0, 0.004), skin * uRosy);
    c = mix(c, sat3(c * vec3(1.05, 0.84, 0.87) + vec3(0.03, 0.0, 0.01)), min(blush, 1.0) * skin * uRosy * 0.42);
    float lips = smoothstep(0.15, 0.42, region.b) * (1.0 - smoothstep(0.55, 0.8, region.b)), k = luma(c); c = mix(c, sat3((k + (c - k) * 1.4) * vec3(1.05, 0.93, 0.97)), lips * uRosy * 0.7);
  }
  if (uEyes > 0.0) { vec3 e = lift(c, 0.55); e += (e - m.rgb) * 0.28; c = mix(c, sat3(e), region.g * uEyes * smoothstep(0.06, 0.3, l)); }
  if (uTeeth > 0.0) {
    float red = (raw.r - raw.b) / max(raw.r, 0.05), tooth = smoothstep(0.55, 0.95, region.b) * smoothstep(0.24, 0.46, l) * (1.0 - smoothstep(0.42, 0.62, red));
    float k = luma(c); c = mix(c, lift(mix(c, vec3(k), 0.62), 0.45), tooth * uTeeth);
  }
  outColor = dither(vec4(sat3(c) * src.a, src.a));` : '  outColor = src;'}
}`;

/** 美颜与美型：一次整幅绘制完成，其余步骤都在小图上。没有可做的事时返回 null */
export function beautify(device: Device, blur: (source: Target, sigma: number) => Target, source: Target, faces: readonly PictureFace[], b: Beauty): Target | null {
  if (!faces.length) return null;
  const skin = Boolean(b.smooth || b.brighten || b.rosy || b.brightEyes || b.whitenTeeth), pulls = device.halfFloat ? facePulls(faces, b) : [], shape = pulls.length > 0;
  if (!skin && !shape) return null;
  const size: Size = { width: source.width, height: source.height }, used: Target[] = [], u: Uniforms = { uTex: source, uSize: [size.width, size.height] };
  const hold = (t: Target) => { used.push(t); return t; };
  if (shape) {
    // 位移场很平滑，按最小作用半径决定精细程度
    const k = Math.min(0.5, Math.max(0.0625, 10 / Math.min(...pulls.map((p) => p.radius)))), field = hold(device.acquire(Math.max(16, size.width * k), Math.max(16, size.height * k), 'rgba16f')), data = new Float32Array(MAX_PULLS * 8);
    pulls.forEach((p, i) => data.set([p.x, p.y, p.radius, p.zoom, p.dx, p.dy, 0, 0], i * 8));
    device.pass('beauty-pull', pullShader, field, { uPull: data, uCount: pulls.length, uSize: [size.width, size.height] });
    u.uField = field;
  }
  if (skin) {
    const k = Math.min(1, 640 / Math.max(size.width, size.height)), region = hold(device.cleared(size.width * k, size.height * k)), widest = Math.max(...faces.map((f) => f.width));
    device.triangles(region, regionTriangles(faces, size));
    const small = device.acquire(Math.ceil(size.width / 2), Math.ceil(size.height / 2), 'rgba16f');
    device.pass('beauty-moment', momentShader, small, { uTex: source });
    const smooth = blur(small, Math.max(0.8, widest * 0.0125));
    device.release(small); hold(smooth);
    const face = new Float32Array(MAX_FACES * 4), cheek = new Float32Array(MAX_FACES * 4), spread = new Float32Array(MAX_FACES * 2);
    faces.forEach((f, i) => {
      // 脸颊：眼睛下方、鼻翼外侧
      const point = (eye: 'leftEye' | 'rightEye', wing: number, edge: number): Point => { const e = mean(f.points(eye)), n = f.at('nose', wing), o = f.at('oval', edge); return { x: e.x * 0.25 + n.x * 0.35 + o.x * 0.4, y: e.y * 0.25 + n.y * 0.35 + o.y * 0.4 }; };
      const left = point('leftEye', 3, 25), right = point('rightEye', 4, 11), nose = f.at('nose', 1);
      face.set([f.center.x, f.center.y, Math.max(f.width, f.height) * 0.62, f.confidence], i * 4);
      cheek.set([left.x, left.y, right.x, right.y], i * 4);
      spread.set([Math.max(1, distance(left, nose) * 0.62), Math.max(1, distance(right, nose) * 0.62)], i * 2);
    });
    Object.assign(u, { uRegion: region, uMean: smooth, uFaces: faces.length, uFace: face, uCheek: cheek, uCheekSize: spread, uSmooth: b.smooth, uBrighten: b.brighten, uRosy: b.rosy, uEyes: b.brightEyes, uTeeth: b.whitenTeeth });
  }
  const out = device.acquire(size.width, size.height);
  device.pass(`beauty${skin ? '+skin' : ''}${shape ? '+shape' : ''}`, finishShader(skin, shape), out, u);
  device.release(...used);
  return out;
}
export const isBeautified = (b: Beauty | null | undefined): b is Beauty => Boolean(b && Object.values(b).some((v) => v !== 0));
