import { MediaError, type ProbedAsset } from '@/contracts';

export async function probe(file: Blob, name: string): Promise<ProbedAsset> {
  const extension = name.split('.').pop()!.toLowerCase();
  const base = { mimeType: file.type, sizeBytes: file.size, durationMs: 0, width: 0, height: 0, fps: 0, hasAudio: false, codec: '' };
  if (extension === 'cube') return { ...base, type: 'lut' };
  if (['ttf', 'otf', 'woff', 'woff2'].includes(extension)) return { ...base, type: 'font' };
  if (file.type.startsWith('image/')) {
    const image = await createImageBitmap(file).catch(() => { throw new MediaError('图片无法识别'); });
    const size = { width: image.width, height: image.height };
    image.close();
    return { ...base, ...size, type: 'image' };
  }
  const url = URL.createObjectURL(file);
  try {
    const el = document.createElement('video');
    el.preload = 'metadata'; el.muted = true;
    await new Promise<void>((resolve, reject) => { el.onloadeddata = () => resolve(); el.onloadedmetadata = () => { if (!el.videoWidth) resolve(); }; el.onerror = () => reject(new MediaError('不支持的文件格式或编码')); el.src = url; });
    const durationMs = Math.round(el.duration * 1000);
    if (!el.videoWidth) return { ...base, type: 'audio', durationMs, hasAudio: true };
    const stream = (el as HTMLVideoElement & { captureStream(): MediaStream }).captureStream();
    return { ...base, type: 'video', durationMs, width: el.videoWidth, height: el.videoHeight, hasAudio: stream.getAudioTracks().length > 0 };
  } finally { URL.revokeObjectURL(url); }
}
