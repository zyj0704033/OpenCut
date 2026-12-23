export const VERTEX = `#version 300 es
in vec2 pos; uniform mat3 uMatrix; out vec2 vUv;
void main() { vUv = pos; vec3 p = uMatrix * vec3(pos - 0.5, 1.0); gl_Position = vec4(p.xy, 0.0, 1.0); }`;

/** 画一个图层：裁剪、方向、翻转、基础调色与滤镜。输出预乘 alpha */
export const LAYER = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 color;
uniform sampler2D uTex; uniform vec4 uCrop; uniform vec2 uFlip; uniform int uRotation; uniform float uOpacity;
uniform vec3 uAdjust; uniform mat4 uFilter; uniform float uFilterAmount;
void main() {
  vec2 uv = mix(vUv, 1.0 - vUv, uFlip);
  uv = uCrop.xy + uv * (1.0 - uCrop.xy - uCrop.zw);
  if (uRotation == 90) uv = vec2(uv.y, 1.0 - uv.x);
  else if (uRotation == 180) uv = 1.0 - uv;
  else if (uRotation == 270) uv = vec2(1.0 - uv.y, uv.x);
  vec4 c = texture(uTex, uv);
  vec3 rgb = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
  rgb += uAdjust.x * 0.3;
  rgb = (rgb - 0.5) * (1.0 + uAdjust.y) + 0.5;
  rgb = mix(vec3(dot(rgb, vec3(0.2126, 0.7152, 0.0722))), rgb, 1.0 + uAdjust.z);
  rgb = mix(rgb, (uFilter * vec4(rgb, 1.0)).rgb, uFilterAmount);
  float a = c.a * uOpacity;
  color = vec4(clamp(rgb, 0.0, 1.0) * a, a);
}`;

/** 整幅画面的后处理：0 直通，1 模糊，2 色差，3 滤镜 */
export const POST = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 color;
uniform sampler2D uTex; uniform vec2 uSize; uniform int uKind; uniform float uAmount; uniform float uTime; uniform mat4 uFilter;
void main() {
  if (uKind == 1) {
    vec4 sum = vec4(0.0); float total = 0.0; float radius = uAmount * 0.04 * uSize.y;
    for (int x = -6; x <= 6; x++) for (int y = -6; y <= 6; y++) {
      vec2 d = vec2(x, y) / 6.0; float w = exp(-dot(d, d) * 2.0);
      sum += texture(uTex, vUv + d * radius / uSize) * w; total += w;
    }
    color = sum / total;
  } else if (uKind == 2) {
    float j = (sin(uTime * 37.0) + sin(uTime * 91.0)) * 0.5; vec2 d = vec2(uAmount * 0.03 * (0.4 + abs(j)), 0.0);
    vec4 r = texture(uTex, vUv - d), g = texture(uTex, vUv), b = texture(uTex, vUv + d);
    color = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
  } else if (uKind == 3) {
    vec4 c = texture(uTex, vUv); color = vec4(mix(c.rgb, clamp((uFilter * vec4(c.rgb, 1.0)).rgb, 0.0, 1.0), uAmount), c.a);
  } else color = texture(uTex, vUv);
}`;

/** 转场：0 叠化，1 推动 */
export const TRANSITION = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 color;
uniform sampler2D uFrom; uniform sampler2D uTo; uniform float uProgress; uniform int uKind; uniform vec2 uDirection;
vec4 at(sampler2D t, vec2 uv) { return any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))) ? vec4(0.0) : texture(t, uv); }
void main() {
  if (uKind == 1) { vec2 s = uDirection * uProgress; color = at(uFrom, vUv - s) + at(uTo, vUv - s + uDirection); }
  else color = mix(texture(uFrom, vUv), texture(uTo, vUv), uProgress);
}`;

const lum = [0.2126, 0.7152, 0.0722] as const;
/** 行主序 3x4 颜色矩阵 → 列主序 mat4 */
const m = (r: number[], g: number[], b: number[]) => new Float32Array([r[0]!, g[0]!, b[0]!, 0, r[1]!, g[1]!, b[1]!, 0, r[2]!, g[2]!, b[2]!, 0, r[3]!, g[3]!, b[3]!, 1]);
export const IDENTITY = m([1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]);
export const FILTERS: Record<string, Float32Array> = {
  filter_clear: m([1.22, -0.05, -0.05, -0.03], [-0.05, 1.22, -0.05, -0.03], [-0.05, -0.05, 1.22, -0.03]),
  filter_warm_film: m([0.92, 0.1, 0, 0.07], [0.05, 0.88, 0.02, 0.05], [0, 0.08, 0.72, 0.06]),
  filter_cool_blue: m([0.82, 0.05, 0.02, -0.01], [0.02, 0.92, 0.06, 0], [0.02, 0.08, 0.98, 0.07]),
  filter_mono: m([...lum.map((x) => x * 1.15), -0.06], [...lum.map((x) => x * 1.15), -0.06], [...lum.map((x) => x * 1.15), -0.06]),
};
