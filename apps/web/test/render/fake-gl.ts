/** 记录调用的假 WebGL2：在 Node 中运行真实渲染器，统计每帧的绘制次数、着色像素、上传量和接口调用数 */
export interface GlStats {
  calls: number; draws: number;
  /** 被着色的像素总数（按视口计） */
  pixels: number;
  uploads: number; uploadBytes: number;
  /** 新分配的纹理存储次数 */
  allocations: number;
  uniforms: number;
}
const TYPES: Record<string, number> = { float: 0x1406, vec2: 0x8b50, vec3: 0x8b51, vec4: 0x8b52, int: 0x1404, mat3: 0x8b5b, sampler2D: 0x8b5e, sampler3D: 0x8b5f };
const CONSTANTS: Record<string, number> = {
  FLOAT: 0x1406, FLOAT_VEC2: 0x8b50, FLOAT_VEC3: 0x8b51, FLOAT_VEC4: 0x8b52, INT: 0x1404, BOOL: 0x8b56, FLOAT_MAT3: 0x8b5b, SAMPLER_2D: 0x8b5e, SAMPLER_3D: 0x8b5f,
  MAX_TEXTURE_SIZE: 0x0d33, LINK_STATUS: 0x8b82, ACTIVE_UNIFORMS: 0x8b86, TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1, TEXTURE_3D: 0x806f, VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30,
};

export function fakeCanvas(width = 1920, height = 1080): { canvas: OffscreenCanvas; stats: GlStats; take(): GlStats } {
  const zero = (): GlStats => ({ calls: 0, draws: 0, pixels: 0, uploads: 0, uploadBytes: 0, allocations: 0, uniforms: 0 });
  const stats = zero(), canvas = { width, height, addEventListener() {}, removeEventListener() {} } as unknown as OffscreenCanvas;
  let view = [0, 0];
  interface Shader { source: string } interface Program { shaders: Shader[]; uniforms: { name: string; type: number; size: number }[] }
  const special: Record<string, (...a: never[]) => unknown> = {
    getParameter: (p: number) => (p === CONSTANTS.MAX_TEXTURE_SIZE ? 8192 : 0), getExtension: (name: string) => (name === 'KHR_parallel_shader_compile' ? null : {}),
    createShader: () => ({ source: '' }), shaderSource: (s: Shader, source: string) => { s.source = source; },
    createProgram: () => ({ shaders: [], uniforms: [] }), attachShader: (p: Program, s: Shader) => { p.shaders.push(s); },
    linkProgram: (p: Program) => {
      const seen = new Map<string, { name: string; type: number; size: number }>();
      // 只统计真正用到的变量，与驱动剔除无用变量的行为一致
      const code = p.shaders.map((s) => s.source.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')).join('\n'), kept: string[] = [], defined = new Set([...code.matchAll(/#define (\w+)/g)].map((m) => m[1]!));
      const stack: boolean[] = [];
      for (const line of code.split('\n')) {
        const when = /^#ifdef (\w+)/.exec(line);
        if (when) stack.push(defined.has(when[1]!)); else if (/^#endif/.test(line)) stack.pop(); else if (stack.every(Boolean)) kept.push(line);
      }
      const live = kept.join('\n');
      for (const [, type, names] of live.matchAll(/uniform (?:highp |mediump )?(\w+) ([^;]+);/g)) for (const n of names!.split(',')) {
        const [, name, size] = /(\w+)\s*(?:\[(\w+)\])?/.exec(n.trim())!;
        if (live.split(new RegExp(`\\b${name}\\b`)).length > 2) seen.set(name!, { name: size ? `${name}[0]` : name!, type: TYPES[type!]!, size: size ? Number(size) || 2 : 1 });
      }
      p.uniforms = [...seen.values()];
    },
    getProgramParameter: (p: Program, k: number) => (k === CONSTANTS.ACTIVE_UNIFORMS ? p.uniforms.length : true), getActiveUniform: (p: Program, i: number) => p.uniforms[i], getUniformLocation: (_: Program, name: string) => ({ name }),
    isContextLost: () => false, checkFramebufferStatus: () => 0x8cd5, createTexture: () => ({}), createFramebuffer: () => ({}), createVertexArray: () => ({}), createBuffer: () => ({}),
    viewport: (_x: number, _y: number, w: number, h: number) => { view = [w, h]; },
    drawArrays: () => { stats.draws++; stats.pixels += view[0]! * view[1]!; },
    texImage2D: (...a: unknown[]) => {
      stats.allocations++;
      const last = a.at(-1) as { width?: number; height?: number } | null;
      if (a.length === 6 && last) { stats.uploads++; stats.uploadBytes += (last.width ?? 0) * (last.height ?? 0) * 4; }
    },
    texSubImage2D: (...a: unknown[]) => { const last = a.at(-1) as { width?: number; height?: number }; stats.uploads++; stats.uploadBytes += (last.width ?? 0) * (last.height ?? 0) * 4; },
  };
  // 首次访问后直接挂在对象上，之后不再经过代理，计时只反映渲染器自身
  const gl: Record<string, unknown> = Object.create(new Proxy({}, {
    get: (_, key) => {
      if (typeof key !== 'string') return undefined;
      const f = special[key] as ((...a: unknown[]) => unknown) | undefined, uniform = key.startsWith('uniform');
      const value = /^[A-Z][A-Z0-9_]*$/.test(key) ? CONSTANTS[key] ?? 1 : (...a: unknown[]) => { stats.calls++; if (uniform) stats.uniforms++; return f?.(...a); };
      Object.defineProperty(gl, key, { value });
      return value;
    },
  }) as object) as Record<string, unknown>;
  Object.defineProperties(gl, { drawingBufferWidth: { get: () => canvas.width }, drawingBufferHeight: { get: () => canvas.height } });
  (canvas as unknown as { getContext: unknown }).getContext = () => gl;
  return { canvas, stats, take: () => { const now = { ...stats }; Object.assign(stats, zero()); return now; } };
}
