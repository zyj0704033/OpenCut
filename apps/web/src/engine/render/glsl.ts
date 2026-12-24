/**
 * 全部着色器共用的约定：uv 左上为 (0,0)，向右向下为正；帧缓冲内也按此方向存放，画到画布时由 uFlip 翻转。
 * 颜色一律为预乘 alpha 的 sRGB。
 */
export const FULLSCREEN = `#version 300 es
out vec2 vUv; uniform float uFlip;
void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); vUv = p; gl_Position = vec4((p * 2.0 - 1.0) * vec2(1.0, uFlip), 0.0, 1.0); }`;

export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
in vec2 vUv; out vec4 outColor;
#define PI 3.14159265359
#define TAU 6.28318530718
/* 浮点结果写入 8 位前加不到一级的抖动，避免大面积渐变出现断层 */
vec4 dither(vec4 c) { float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5; return vec4(clamp(c.rgb + n / 255.0, 0.0, c.a), c.a); }
`;

export const COMMON = `
float sat1(float x) { return clamp(x, 0.0, 1.0); }
vec3 sat3(vec3 x) { return clamp(x, 0.0, 1.0); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
uvec2 scramble(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u;
  return v;
}
vec2 hash2(vec2 p) { return vec2(scramble(floatBitsToUint(p + 0.0))) / 4294967295.0; }
float hash(vec2 p) { return hash2(p).x; }
float hash(float p) { return hash2(vec2(p, 7.31)).x; }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float noise(float x) { float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = rot(0.6) * p * 2.03 + 17.1; a *= 0.5; } return v / 0.97; }
vec3 hsv2rgb(vec3 c) { vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), sat3(p - 1.0), c.y); }
vec3 rgb2hsv(vec3 c) {
  float v = max(c.r, max(c.g, c.b)), d = v - min(c.r, min(c.g, c.b)), h = 0.0;
  if (d > 1e-5) h = v == c.r ? mod((c.g - c.b) / d, 6.0) : v == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, v > 0.0 ? d / v : 0.0, v);
}
float easeIn(float p) { return p * p * p; }
float easeOut(float p) { p = 1.0 - p; return 1.0 - p * p * p; }
float easeInOut(float p) { return p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(2.0 - 2.0 * p, 3.0) * 0.5; }
float backOut(float p) { p -= 1.0; return 1.0 + 2.70158 * p * p * p + 1.70158 * p * p; }
vec2 mirrorUv(vec2 uv) { return 1.0 - abs(mod(uv, 2.0) - 1.0); }
/* 五角星与心形的有向距离，外框约为 ±0.5，y 向下 */
float sdStar(vec2 p, float r, float inner) {
  float a = atan(p.x, -p.y), n = PI / 5.0; a = mod(a + n, 2.0 * n) - n;
  vec2 q = length(p) * vec2(cos(a), abs(sin(a))), A = vec2(r, 0.0), B = inner * r * vec2(cos(n), sin(n)), e = B - A;
  float t = clamp(dot(q - A, e) / dot(e, e), 0.0, 1.0);
  return length(q - A - e * t) * sign(e.x * (q.y - A.y) - e.y * (q.x - A.x)) * -1.0;
}
float sdHeart(vec2 p) {
  p = vec2(abs(p.x) * 1.207, (0.5 - p.y) * 1.104);
  if (p.y + p.x > 1.0) return (length(p - vec2(0.25, 0.75)) - sqrt(2.0) / 4.0) / 1.155;
  vec2 a = p - vec2(0.0, 1.0), b = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y) / 1.155;
}
`;
