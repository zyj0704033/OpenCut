import type { Face } from '@opencut/core';
import { MediaError, type ExportCapabilities, type ExportOptions, type ExportResult, type Exporter, type MediaFrame, type PcmAudio } from '@/contracts';
import type { AudioEngine } from './audio/client.ts';
import { chooseAudio, videoConfig } from './encode.ts';
import type { FromExport, HostJob, ToExport } from './export/protocol.ts';
import { runExport, type ExportHooks } from './export/run.ts';
import type { MediaDeps } from './index.ts';
import { pruneExports } from './io/sink.ts';
import { loadSvg } from './video/images.ts';
import type { MediaLibrary } from './video/library.ts';
import type { ProxyBuilder } from './video/proxy.ts';

/** 取消后等导出线程收拾临时文件的时间，过时直接终止 */
const ABORT_GRACE = 3000;

async function detect(): Promise<ExportCapabilities> {
  const list: ExportOptions['videoCodec'][] = ['h264', 'hevc', 'vp9', 'av1'];
  const [ok, inMp4, inWebm] = await Promise.all([Promise.all(list.map((c) => videoConfig(c, 1280, 720, 30, 5_000_000))), chooseAudio('mp4', 192_000), chooseAudio('webm', 192_000)]);
  const videoCodecs = list.filter((_, i) => ok[i]), audioCodecs = { mp4: inMp4?.kind ?? null, webm: inWebm ? 'opus' as const : null };
  let maxHeight = 1080;
  for (const [w, h] of [[2560, 1440], [3840, 2160]] as const) if ((await Promise.all(videoCodecs.map((c) => videoConfig(c, w, h, 30, 20_000_000)))).some(Boolean)) maxHeight = h;
  const mp4 = videoCodecs.some((c) => c !== 'vp9'), webm = videoCodecs.some((c) => c === 'vp9' || c === 'av1');
  return { formats: [...(mp4 ? ['mp4' as const] : []), ...(webm ? ['webm' as const] : []), 'gif', ...(audioCodecs.mp4 === 'aac' ? ['m4a' as const] : []), 'mp3', 'wav'], videoCodecs, audioCodecs, maxHeight };
}

export function createExporter(deps: MediaDeps, engine: { library: MediaLibrary; audio: AudioEngine; proxies: ProxyBuilder }): Exporter {
  let capabilities: Promise<ExportCapabilities> | null = null;

  /** 导出线程请主线程代办的工作 */
  async function host(job: HostJob): Promise<{ value: unknown; transfer?: Transferable[] }> {
    switch (job.kind) {
      case 'decode': { const pcm: PcmAudio | null = await engine.audio.decodeWhole(job.data); return { value: pcm, transfer: pcm?.channels.map((c) => c.buffer) ?? [] }; }
      case 'svg': { const image = await loadSvg(job.data); return { value: image, transfer: image ? [image] : [] }; }
      case 'faces': { const faces: readonly Face[] = await deps.faces.getFaces(job.data).finally(() => release(job.data.frame)); return { value: faces }; }
      case 'matte': {
        const matte = await deps.mattes.getMatte(job.data).finally(() => release(job.data.frame));
        if (!matte) return { value: null };
        const source = await createImageBitmap(matte.source);
        return { value: { ...matte, source } satisfies MediaFrame, transfer: [source] };
      }
    }
  }
  const release = ({ source }: MediaFrame): void => { if ('close' in source) source.close(); };

  /** 线程打不开时返回 null，由主线程代为导出 */
  function runInWorker(draft: Parameters<Exporter['run']>[0], options: ExportOptions, { onProgress, signal }: ExportHooks): Promise<ExportResult> | null {
    let worker: Worker;
    try { worker = new Worker(new URL('./export/export.worker.ts', import.meta.url), { type: 'module', name: 'opencut-export' }); } catch { return null; }
    return new Promise<ExportResult>((resolve, reject) => {
      let ready = false, grace = 0;
      const send = (m: ToExport, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
      const cancel = () => { send({ abort: true }); grace = window.setTimeout(() => settle(() => reject(signal!.reason as Error)), ABORT_GRACE); };
      const settle = (finish: () => void) => { clearTimeout(grace); signal?.removeEventListener('abort', cancel); worker.terminate(); finish(); };
      signal?.addEventListener('abort', cancel);
      worker.onmessage = ({ data }: MessageEvent<FromExport>) => {
        if ('ready' in data) { ready = true; send({ start: { draft, options } }); }
        else if ('ask' in data) void host(data).catch((error: unknown) => { console.warn('导出辅助任务失败', error); return { value: data.kind === 'faces' ? [] : null, transfer: [] }; }).then(({ value, transfer }) => send({ reply: data.ask, value }, transfer));
        else if ('progress' in data) { if (!signal?.aborted) onProgress?.(data.progress); }
        else if ('done' in data) settle(() => { if (signal?.aborted) reject(signal.reason as Error); else resolve(data.done); });
        else settle(() => reject(signal?.aborted ? signal.reason as Error : new MediaError(data.failed.message)));
      };
      worker.onerror = (e) => {
        e.preventDefault();
        console.warn('导出线程异常', e.message);
        settle(() => { if (ready) reject(new MediaError('导出意外中断，请重试；若反复出现，请降低分辨率')); else inPage(draft, options, { ...(onProgress ? { onProgress } : {}), ...(signal ? { signal } : {}) }).then(resolve, reject); });
      };
    });
  }
  const inPage: typeof run = (draft, options, hooks = {}) => runExport({ ...deps, ...engine }, draft, options, hooks);

  async function run(...[draft, options, hooks = {}]: Parameters<Exporter['run']>): Promise<ExportResult> {
    hooks.signal?.throwIfAborted();
    // 渲染期间让出算力；长时间导出时防止电脑休眠
    const resume = engine.proxies.hold(), lock = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      await pruneExports(1);
      return await (runInWorker(draft, options, hooks) ?? inPage(draft, options, hooks));
    } finally { resume(); void lock?.release().catch(() => undefined); }
  }
  return { getCapabilities: () => (capabilities ??= detect()), run };
}
