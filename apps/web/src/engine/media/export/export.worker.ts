import type { Face } from '@opencut/core';
import type { FaceProvider, MatteProvider, MediaFrame, PcmAudio } from '@/contracts';
import { audioFile } from '@/content/audio/library.ts';
import { createContentRenderer } from '@/content/renderer.ts';
import { createRenderEngine } from '@/engine/render';
import { OpfsAssetFiles } from '@/storage/files.ts';
import { AudioEngine } from '../audio/client.ts';
import { MediaLibrary } from '../video/library.ts';
import type { FromExport, HostJobs, ToExport } from './protocol.ts';
import { runExport } from './run.ts';

/** 导出线程：渲染、编码、写盘都在这里，界面因此始终流畅，页面切到后台也不会变慢 */
const scope = self as unknown as { postMessage(m: FromExport, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToExport>) => void) | null };

let nextAsk = 1;
const asks = new Map<number, (v: unknown) => void>();
const ask = <K extends keyof HostJobs, T>(kind: K, data: HostJobs[K], transfer: Transferable[] = []) => new Promise<T>((resolve) => {
  const id = nextAsk++;
  asks.set(id, resolve as (v: unknown) => void);
  scope.postMessage({ ask: id, kind, data } as FromExport, transfer);
});

/** 分析模型的输入远小于画面，图片先缩小再传 */
const LONG_SIDE = 1280;
async function portable(frame: MediaFrame): Promise<{ frame: MediaFrame; transfer: Transferable[] }> {
  if (frame.source instanceof VideoFrame) { const source = frame.source.clone(); return { frame: { ...frame, source }, transfer: [source] }; }
  const { width, height } = frame.source as ImageBitmap, k = Math.min(1, LONG_SIDE / Math.max(width, height));
  const source = await createImageBitmap(frame.source, { resizeWidth: Math.max(1, Math.round(width * k)), resizeHeight: Math.max(1, Math.round(height * k)) });
  return { frame: { ...frame, source }, transfer: [source] };
}
function hostMattes(): MatteProvider {
  const close = (m: MediaFrame | null) => { if (m && 'close' in m.source) m.source.close(); };
  /** 每个片段最近一次的遮罩：静止的画面不必重复询问 */
  const last = new Map<string, { key: string; matte: Promise<MediaFrame | null> }>();
  return {
    getMatte({ clipId, target, assetId, sourceMs, frame: f }) {
      const slot = `${clipId}|${target}`, hit = last.get(slot);
      if (hit?.key === f.key) return hit.matte;
      void hit?.matte.then(close, () => undefined);
      const matte = portable(f).then(({ frame, transfer }) => ask<'matte', MediaFrame | null>('matte', { clipId, target, assetId, sourceMs, frame }, transfer));
      last.set(slot, { key: f.key, matte });
      return matte;
    },
    peekMatte: () => null,
  };
}
function hostFaces(): FaceProvider {
  return {
    async getFaces({ clipId, assetId, sourceMs, frame: f }) { const { frame, transfer } = await portable(f); return ask<'faces', readonly Face[]>('faces', { clipId, assetId, sourceMs, frame }, transfer); },
    peekFaces: () => null,
  };
}

const control = new AbortController();
scope.onmessage = ({ data }) => {
  if ('reply' in data) { asks.get(data.reply)?.(data.value); asks.delete(data.reply); return; }
  if ('abort' in data) { control.abort(); return; }
  const files = new OpfsAssetFiles();
  files.setResourceResolver(audioFile);
  const environment = {
    files, render: createRenderEngine(), content: createContentRenderer({ files }), mattes: hostMattes(), faces: hostFaces(),
    library: new MediaLibrary(files, (blob) => ask<'svg', ImageBitmap | null>('svg', blob)), audio: new AudioEngine(files, (asset) => ask<'decode', PcmAudio | null>('decode', asset)),
  };
  void runExport(environment, data.start.draft, data.start.options, { signal: control.signal, onProgress: (progress) => scope.postMessage({ progress }) }).then(
    (done) => scope.postMessage({ done }),
    (error: unknown) => scope.postMessage({ failed: error instanceof Error || error instanceof DOMException ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) } }),
  );
};
scope.postMessage({ ready: true });
