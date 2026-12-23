import { COMMON, HEAD } from './glsl.ts';

/**
 * 缩略图用的两幅示例画面，全部由着色器生成，没有版权负担。
 * 0：清晨湖畔的雪山与热气球，冷暖、肤色、绿植、天空俱全，便于看出调色差异；1：海上落日，用作转场的后一画面。
 */
export const sampleShader = (): string => `${HEAD}${COMMON}
uniform int uScene; uniform vec2 uSize;
float ridge(float x, float f, float seed, float rough) { float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * abs(noise(vec2(x * f, seed)) * 2.0 - 1.0); f *= 2.0; a *= rough; seed += 3.7; } return 1.0 - v; }
vec3 balloon(vec3 c, vec2 p, vec2 o, float r, vec3 a, vec3 b) {
  vec2 d = (p - o) / r; float h = d.y < 0.0 ? length(d) : length(vec2(d.x / max(0.12, 1.0 - d.y * d.y * 0.52), d.y * 0.72)), w = 0.03;
  float stripe = step(0.5, fract(asin(clamp(d.x / max(0.1, sqrt(max(0.0, 1.0 - d.y * d.y * 0.55))), -1.0, 1.0)) * 1.6 + 0.25));
  vec3 k = mix(a, b, stripe) * (0.78 + 0.42 * sat1(0.5 - d.x * 0.6 - d.y * 0.5));
  c = mix(c, k, smoothstep(1.0, 1.0 - w, h) * step(d.y, 1.26));
  vec2 q = abs(d - vec2(0.0, 1.66)) - vec2(0.17, 0.13); c = mix(c, vec3(0.42, 0.25, 0.12), smoothstep(w, 0.0, max(q.x, q.y)));
  return mix(c, vec3(0.3, 0.2, 0.15), smoothstep(0.03, 0.0, abs(abs(d.x) - 0.13 - (1.5 - d.y) * 0.25)) * step(1.24, d.y) * step(d.y, 1.54));
}
vec3 dayLand(vec2 p) {
  vec3 sky = mix(vec3(0.24, 0.52, 0.86), vec3(0.98, 0.83, 0.66), pow(sat1(p.y / 0.6), 1.35));
  float cloud = fbm(vec2(p.x * 3.2 + 2.0, p.y * 9.0)); sky = mix(sky, vec3(1.0, 0.95, 0.9), smoothstep(0.52, 0.8, cloud) * 0.75 * smoothstep(0.52, 0.12, p.y));
  sky += vec3(1.0, 0.72, 0.4) * exp(-length((p - vec2(0.76, 0.42)) * vec2(1.0, 1.3)) * 5.5) * 0.5;
  vec3 c = sky;
  float far = 0.6 - ridge(p.x + 0.33, 1.7, 4.0, 0.52) * 0.36;
  if (p.y > far) {
    // 山体明暗沿山坡倾斜，雪线随起伏变化
    float down = p.y - far; vec2 q = vec2(p.x * 9.0 + down * 7.0, p.y * 11.0), r = vec2(p.x * 9.0 - down * 6.0, p.y * 9.0 + 5.0);
    float fold = abs(noise(q) * 2.0 - 1.0) * 0.6 + abs(noise(q * 2.3) * 2.0 - 1.0) * 0.4, other = abs(noise(r * 1.4) * 2.0 - 1.0), lit = sat1(0.12 + fold * 0.9 + (p.x - 0.3) * 0.25 - other * 0.35);
    vec3 rock = mix(vec3(0.24, 0.29, 0.44), vec3(0.72, 0.6, 0.58), lit), ice = mix(vec3(0.58, 0.68, 0.88), vec3(1.0, 0.97, 0.93), smoothstep(0.1, 0.6, lit));
    c = mix(rock, ice, smoothstep(0.2, 0.05, down + (other - 0.4) * 0.13)); c = mix(c, vec3(0.86, 0.8, 0.8), smoothstep(0.36, 0.6, p.y) * 0.55);
  }
  float mid = 0.61 - ridge(p.x + 1.8, 1.3, 9.0, 0.55) * 0.13; if (p.y > mid) { float t = noise(vec2(p.x * 95.0, p.y * 30.0)); c = mix(vec3(0.13, 0.36, 0.26), vec3(0.42, 0.6, 0.28), t * 0.6 + 0.4 * smoothstep(0.1, 0.0, p.y - mid)); c = mix(c, vec3(0.85, 0.8, 0.7), 0.16); }
  return c;
}
void main() {
  vec2 p = vUv; vec3 c;
  if (uScene == 0) {
    float shore = 0.635; c = p.y < shore ? dayLand(p) : vec3(0.0);
    if (p.y >= shore) { float d = (p.y - shore) / (1.0 - shore); vec2 r = vec2(p.x + (noise(vec2(p.x * 9.0, p.y * 120.0)) - 0.5) * 0.02 * (0.4 + d), shore - (p.y - shore) * 1.25 + (noise(vec2(p.x * 6.0, p.y * 90.0)) - 0.5) * 0.014); c = dayLand(r) * vec3(0.72, 0.84, 0.92) + vec3(0.0, 0.03, 0.05); c = mix(c, vec3(0.1, 0.36, 0.46), 0.18 + 0.3 * d); }
    c = balloon(c, p, vec2(0.33, 0.3), 0.125, vec3(0.95, 0.24, 0.2), vec3(1.0, 0.86, 0.55)); c = balloon(c, p, vec2(0.7, 0.2), 0.05, vec3(0.98, 0.66, 0.14), vec3(0.98, 0.95, 0.9));
    float grass = 0.93 - 0.08 * smoothstep(0.35, 0.0, p.x) - 0.05 * smoothstep(0.7, 1.0, p.x) - 0.045 * noise(vec2(p.x * 80.0, 1.0)) * noise(vec2(p.x * 13.0, 2.0)); if (p.y > grass) { float n = noise(vec2(p.x * 120.0, p.y * 22.0)); c = mix(vec3(0.12, 0.27, 0.1), vec3(0.45, 0.62, 0.2), n * smoothstep(0.16, 0.0, p.y - grass)); vec2 f = p * vec2(26.0, 26.0), i = floor(f); vec2 h = hash2(i); c = mix(c, h.x > 0.5 ? vec3(1.0, 0.83, 0.25) : vec3(0.95, 0.45, 0.62), smoothstep(0.17, 0.1, length(f - i - 0.3 - h * 0.4)) * step(0.45, h.y) * step(0.015, p.y - grass)); }
  } else {
    float horizon = 0.6; vec2 s = vec2(0.46, 0.45); float t = p.y / horizon;
    c = mix(vec3(0.17, 0.1, 0.36), vec3(0.93, 0.33, 0.42), smoothstep(0.0, 0.66, t)); c = mix(c, vec3(1.0, 0.68, 0.36), smoothstep(0.55, 1.0, t));
    float cl = fbm(vec2(p.x * 2.6 + 8.0, p.y * 14.0)); c = mix(c, mix(vec3(0.42, 0.14, 0.42), vec3(1.0, 0.56, 0.42), t), smoothstep(0.5, 0.74, cl) * 0.7);
    float d = length(p - s); c += vec3(1.0, 0.5, 0.2) * exp(-d * 6.0) * 0.5; c = mix(c, vec3(1.0, 0.94, 0.72), smoothstep(0.125, 0.12, d));
    if (p.y > horizon) { float k = (p.y - horizon) / (1.0 - horizon); vec3 sea = mix(vec3(0.62, 0.27, 0.42), vec3(0.07, 0.07, 0.2), pow(k, 0.65)); float w = noise(vec2(p.x * (18.0 - 9.0 * k), pow(k, 0.6) * 44.0)); sea *= 0.8 + 0.4 * w; float path = smoothstep(0.05 + 0.19 * k, 0.0, abs(p.x - s.x + (w - 0.5) * 0.11)); c = mix(sea, vec3(1.0, 0.76, 0.45), path * smoothstep(0.4, 0.62, w) * 0.95); }
    float hill = horizon - 0.075 * ridge(p.x + 5.0, 1.1, 2.0, 0.5) * smoothstep(0.62, 0.95, p.x) * 1.7; if (p.y > hill && p.y < horizon) c = vec3(0.2, 0.1, 0.25);
    vec2 q = p - vec2(0.2, 0.612); float hull = max(abs(q.x) - 0.075 + max(q.y, 0.0) * 1.1, max(-q.y, q.y - 0.024)); float sail = max(max(-q.x + 0.004, q.y + 0.012), q.x - 0.062 * (q.y + 0.17) / 0.16), jib = max(max(q.x + 0.004, q.y + 0.012), -q.x - 0.042 * (q.y + 0.14) / 0.13); c = mix(c, vec3(0.99, 0.93, 0.86), smoothstep(0.003, 0.0, min(sail, jib))); c = mix(c, vec3(0.13, 0.07, 0.16), smoothstep(0.003, 0.0, hull));
  }
  outColor = vec4(sat3(c), 1.0);
}`;
