import { FRAME_TOLERANCE_MS } from '@opencut/core';
import type { AssetFiles, FrameRequest, FrameSource, MediaFrame } from '@/contracts';

interface VideoStream { key: string; element: HTMLVideoElement; ready: Promise<boolean>; shownMs: number; busy: Promise<void> | null }

/** 用 <video> 定位取帧 */
export class ElementFrameSource implements FrameSource {
  private readonly files: AssetFiles;
  private readonly images = new Map<string, Promise<ImageBitmap | null>>();
  private readonly decoded = new Map<string, ImageBitmap | null>();
  private readonly videos = new Map<string, VideoStream>();
  constructor(files: AssetFiles) { this.files = files; }

  private image(request: FrameRequest): Promise<ImageBitmap | null> {
    const { id } = request.asset;
    let p = this.images.get(id);
    if (!p) { p = this.files.get(request.asset).then((b) => (b ? createImageBitmap(b) : null)).catch(() => null); this.images.set(id, p); void p.then((i) => this.decoded.set(id, i)); }
    return p;
  }
  private video(request: FrameRequest): VideoStream {
    const key = JSON.stringify(request.asset.source);
    let s = this.videos.get(request.stream);
    if (s?.key === key) return s;
    if (s) this.close(request.stream);
    const element = document.createElement('video');
    element.muted = true; element.preload = 'auto'; element.playsInline = true;
    const ready = this.files.get(request.asset).then((blob) => new Promise<boolean>((resolve) => {
      if (!blob) { resolve(false); return; }
      element.onloadeddata = () => resolve(true); element.onerror = element.onabort = element.onemptied = () => resolve(false);
      element.src = URL.createObjectURL(blob);
    }));
    s = { key, element, ready, shownMs: -1, busy: null };
    this.videos.set(request.stream, s);
    return s;
  }
  private async seek(s: VideoStream, ms: number): Promise<void> {
    if (!(await s.ready) || Math.abs(s.shownMs - ms) < 1) return;
    s.shownMs = ms;
    await new Promise<void>((resolve) => { s.element.onseeked = s.element.onemptied = () => resolve(); s.element.currentTime = (ms + FRAME_TOLERANCE_MS) / 1000; });
  }
  private wrap(request: FrameRequest, s: VideoStream): MediaFrame | null {
    const { element } = s;
    return element.readyState >= 2 ? { source: element, width: element.videoWidth, height: element.videoHeight, rotation: 0, key: `${s.key}@${s.shownMs}` } : null;
  }
  private still(request: FrameRequest, image: ImageBitmap | null): MediaFrame | null {
    return image && { source: image, width: image.width, height: image.height, rotation: 0, key: request.asset.id };
  }
  async getFrame(request: FrameRequest): Promise<MediaFrame | null> {
    if (request.asset.type === 'image') return this.still(request, await this.image(request));
    const s = this.video(request);
    while (s.busy) await s.busy;
    s.busy = this.seek(s, request.sourceMs).finally(() => { s.busy = null; });
    await s.busy;
    return this.wrap(request, s);
  }
  peekFrame(request: FrameRequest): MediaFrame | null {
    if (request.asset.type === 'image') { void this.image(request); return this.still(request, this.decoded.get(request.asset.id) ?? null); }
    const s = this.video(request);
    if (!s.busy) s.busy = this.seek(s, request.sourceMs).finally(() => { s.busy = null; });
    return this.wrap(request, s);
  }
  private close(stream: string): void {
    const s = this.videos.get(stream);
    if (!s) return;
    URL.revokeObjectURL(s.element.src); s.element.removeAttribute('src'); s.element.load();
    this.videos.delete(stream);
  }
  retain(streams: ReadonlySet<string>): void { for (const id of [...this.videos.keys()]) if (!streams.has(id)) this.close(id); }
  dispose(): void { this.retain(new Set()); for (const i of this.decoded.values()) i?.close(); this.decoded.clear(); this.images.clear(); }
}
