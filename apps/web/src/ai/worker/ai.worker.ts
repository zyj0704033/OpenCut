/// <reference lib="webworker" />
import type { AiMethod, FromWorker, Progress, ToWorker } from './protocol.ts';
import { matte } from './matte.ts';
import { Runtime } from './runtime.ts';
import { detectSpeech, transcribe } from './speech.ts';
import { speak } from './voice.ts';

declare const self: DedicatedWorkerGlobalScope;
const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);
const methods = { transcribe, detectSpeech, speak, matte } as unknown as Record<AiMethod, (rt: Runtime, params: unknown) => Promise<unknown>>;
const running = new Map<number, AbortController>();
/** 推理会占满线程，任务按先后逐个执行 */
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'cancel') { running.get(data.id)?.abort(); return; }
  const { id, method, params, hosts } = data, abort = new AbortController();
  running.set(id, abort);
  queue = queue.then(async () => {
    try {
      abort.signal.throwIfAborted();
      const result = await methods[method](new Runtime(hosts, abort.signal, (progress: Progress) => post({ type: 'progress', id, progress })), params);
      abort.signal.throwIfAborted();
      const buffers = Object.values(result as object).flatMap((v) => (ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : []));
      post({ type: 'result', id, result }, buffers);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      post({ type: 'error', id, name: abort.signal.aborted ? 'AbortError' : error.name, message: error.message });
    } finally { running.delete(id); }
  });
};
