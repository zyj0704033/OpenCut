/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { Face } from '@opencut/core';
import { Picture, findFaces, type FaceModels } from './lib/faces.ts';

// 模型文件不入库（见 models/README.md）。缺少时应用照常构建运行，只是美颜给出提示
const MODELS = import.meta.glob<string>('./models/*.onnx', { query: '?url', import: 'default', eager: true });
const modelUrl = (name: string) => MODELS[`./models/${name}.onnx`] ?? (() => { throw new Error('缺少人脸模型文件'); })();

export interface FaceJob { id: number; image: ImageBitmap; known: Face[]; search: boolean }
/** id 为 0 表示引擎载入完成（或失败） */
export interface FaceReply { id: number; faces: Face[]; error?: string }
declare const self: DedicatedWorkerGlobalScope;

// 引擎与模型都随应用分发，不联网。两个模型都很小，单线程已足够快
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
ort.env.logLevel = 'error';
const load = async (): Promise<FaceModels> => {
  const open = async (url: string) => ort.InferenceSession.create(new Uint8Array(await (await fetch(new URL(url, self.location.href))).arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
  const detector = await open(modelUrl('face-detector')), mesh = await open(modelUrl('face-mesh'));
  const run = async (session: ort.InferenceSession, image: Float32Array, side: number) => session.run({ image: new ort.Tensor('float32', image, [1, side, side, 3]) });
  return {
    detect: async (image) => { const r = await run(detector, image, 128); return { boxes: r.boxes!.data as Float32Array, scores: r.scores!.data as Float32Array }; },
    mesh: async (image) => { const r = await run(mesh, image, 256); return { points: r.points!.data as Float32Array, presence: (r.presence!.data as Float32Array)[0]! }; },
  };
};
const failed = (id: number, e: unknown) => self.postMessage({ id, faces: [], error: e instanceof Error ? e.message : String(e) } satisfies FaceReply);
const ready = load();
ready.then(() => self.postMessage({ id: 0, faces: [] } satisfies FaceReply), (e) => failed(0, e));
const canvas = new OffscreenCanvas(1, 1), g = canvas.getContext('2d', { willReadFrequently: true })!;
let queue: Promise<unknown> = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<FaceJob>) => {
  queue = queue.then(async () => {
    const { id, image, known, search } = data;
    try {
      const { width, height } = image;
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      g.drawImage(image, 0, 0); image.close();
      const picture = new Picture(g.getImageData(0, 0, width, height));
      const faces = await findFaces(await ready, picture, known, search);
      self.postMessage({ id, faces } satisfies FaceReply, faces.map((f) => f.points.buffer as ArrayBuffer));
    } catch (e) { failed(id, e); }
  });
};
