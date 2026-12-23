import { env, LogLevel } from '@huggingface/transformers';
import * as ort from 'onnxruntime-web/webgpu';
import factoryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { MODELS, type ModelId } from '../models/registry.ts';
import { cachedFiles, fetchModel, modelUrl, ModelDownloadError } from '../models/store.ts';
import type { Progress } from './protocol.ts';

// 推理引擎与模型都不经第三方 CDN：引擎随应用分发，模型经由统一的缓存下载
env.logLevel = LogLevel.ERROR;
env.useBrowserCache = false;
env.useWasmCache = false;
env.allowLocalModels = false;
const wasm = ort.env.wasm;
wasm.wasmPaths = { mjs: new URL(factoryUrl, self.location.href).href, wasm: new URL(wasmUrl, self.location.href).href };
// 线程数超过高性能核心数反而更慢
wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.ceil((navigator.hardwareConcurrency || 4) / 2))) : 1;
ort.env.logLevel = 'error';

/** 已载入的模型。同一 Worker 反复使用时不必重新初始化 */
const loaded = new Map<string, Promise<unknown>>();

export { ort };
/** 一次任务的上下文：下载源、取消信号、进度上报 */
export class Runtime {
  private readonly hosts: string[];
  readonly signal: AbortSignal;
  private readonly report: (p: Progress) => void;
  constructor(hosts: string[], signal: AbortSignal, report: (p: Progress) => void) { this.hosts = hosts; this.signal = signal; this.report = report; }

  progress(ratio: number, extra: Partial<Progress> = {}): void { this.signal.throwIfAborted(); this.report({ phase: 'run', ratio, ...extra }); }

  /** 先把这些模型的大文件下载好（合并计算进度），再执行 */
  async ensure(ids: readonly ModelId[], skip: (file: string) => boolean = () => false): Promise<void> {
    const have = await cachedFiles();
    const wanted = ids.flatMap((id) => Object.entries(MODELS[id].files).filter(([f]) => !skip(f)).map(([file, size]) => ({ url: modelUrl(MODELS[id].repo, file), size })));
    const missing = wanted.filter((f) => !have.has(f.url));
    if (missing.length) {
      const total = missing.reduce((n, f) => n + f.size, 0), done = new Map<string, number>();
      this.report({ phase: 'download', ratio: 0, loaded: 0, total });
      let last = 0;
      const onProgress = (url: string, bytes: number) => {
        done.set(url, bytes);
        const now = performance.now();
        if (now - last < 100) return;
        last = now;
        const sum = [...done.values()].reduce((a, b) => a + b, 0);
        this.report({ phase: 'download', ratio: Math.min(1, sum / total), loaded: Math.min(sum, total), total });
      };
      for (const f of missing) { const r = await fetchModel(f.url, { hosts: this.hosts, signal: this.signal, onProgress }); if (!r.ok) throw new ModelDownloadError(`下载地址缺少模型文件（${f.url.split('/').pop()}）`); await r.body?.cancel(); }
    }
    this.report({ phase: 'load', ratio: 0 });
  }
  /** transformers.js 的全部下载都走这里 */
  useTransformers(): void {
    env.fetch = async (input) => {
      const url = String(input);
      return url.startsWith('http') ? fetchModel(url, { hosts: this.hosts, signal: this.signal }) : fetch(url);
    };
  }
  async file(repo: string, path: string): Promise<ArrayBuffer> {
    const r = await fetchModel(modelUrl(repo, path), { hosts: this.hosts, signal: this.signal });
    if (!r.ok) throw new ModelDownloadError(`下载地址缺少模型文件（${path}）`);
    return r.arrayBuffer();
  }
  /** 载入一次并保留；失败可重试 */
  once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let p = loaded.get(key) as Promise<T> | undefined;
    if (!p) { p = load(); loaded.set(key, p); p.catch(() => loaded.delete(key)); }
    return p;
  }
  /** 改用 CPU 重新载入；之后的调用都沿用它 */
  sessionOnCpu(id: 'person' | 'foreground'): Promise<ort.InferenceSession> {
    const old = loaded.get(`session:${id}`) as Promise<ort.InferenceSession> | undefined;
    loaded.delete(`session:${id}`);
    void old?.then((s) => s.release()).catch(() => undefined);
    return this.session(id);
  }
  session(id: 'vad' | 'person' | 'foreground', gpu = false): Promise<ort.InferenceSession> {
    return this.once(`session:${id}`, async () => {
      await this.ensure([id]);
      const data = new Uint8Array(await this.file(MODELS[id].repo, 'onnx/model.onnx'));
      const options: ort.InferenceSession.SessionOptions = { graphOptimizationLevel: 'all', logSeverityLevel: 3 };
      if (gpu && (await hasGpu())) try { return await ort.InferenceSession.create(data, { ...options, executionProviders: ['webgpu'] }); } catch { /* 显卡不支持该模型时改用 CPU */ }
      return ort.InferenceSession.create(data, { ...options, executionProviders: ['wasm'] });
    });
  }
}

let gpu: Promise<boolean> | null = null;
/** 有真正的显卡并支持半精度；软件模拟的不算 */
export function hasGpu(): Promise<boolean> {
  gpu ??= (async () => {
    try { const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }); return Boolean(adapter && !adapter.info.isFallbackAdapter && adapter.info.architecture !== 'swiftshader' && adapter.features.has('shader-f16')); } catch { return false; }
  })();
  return gpu;
}
