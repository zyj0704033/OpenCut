import { parentPort } from 'node:worker_threads';
import { bleed, decodePng } from './bleed.ts';

parentPort!.on('message', (png: Uint8Array) => {
  try {
    const r = decodePng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
    bleed(r);
    const whole = r.data.byteOffset === 0 && r.data.byteLength === r.data.buffer.byteLength ? r.data : Buffer.from(Uint8Array.from(r.data).buffer);
    parentPort!.postMessage({ width: r.width, height: r.height, data: whole }, [whole.buffer as ArrayBuffer]);
  } catch (e) { parentPort!.postMessage({ error: (e as Error).message }); }
});
