import { MediaError, type ProbedAsset } from '@/contracts';
import { parseCube } from '@/engine/render/lut.ts';
import type { AudioTrack, VideoTrack } from './io/types.ts';
import { openMedia } from './io/open.ts';
import { loadImage } from './video/images.ts';
import { VideoIndex, VideoStream } from './video/stream.ts';

const FONTS = ['ttf', 'otf', 'woff', 'woff2'];
const NAMES: [RegExp, string][] = [[/^hvc|^hev|HEVC/, 'HEVC (H.265)'], [/^avc/, 'H.264'], [/^av01/, 'AV1'], [/^vp09/, 'VP9'], [/^vp8/, 'VP8']];
const friendly = (codec: string) => NAMES.find(([r]) => r.test(codec))?.[1] ?? codec;

async function checkVideo(blob: Blob, track: VideoTrack): Promise<void> {
  const index = new VideoIndex(blob, track), name = friendly(track.codec);
  const { supported } = await VideoDecoder.isConfigSupported(index.config).catch(() => ({ supported: false }));
  if (!supported) throw new MediaError(`此电脑的浏览器无法解码 ${name} 视频，请先转换为 H.264`);
  // 真正解出一帧：参数看似正常但数据损坏的文件在此被发现
  const stream = new VideoStream(index, { ahead: 0 });
  try { if (!(await stream.get(0))) throw new MediaError('视频已损坏，无法解码'); } finally { stream.close(); }
}
async function audioPlayable(track: AudioTrack): Promise<boolean> {
  if (track.pcm) return true;
  const r = await AudioDecoder.isConfigSupported({ codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels, ...(track.description ? { description: track.description } : {}) }).catch(() => null);
  return r?.supported === true;
}

/** 按文件内容识别类型；扩展名只用于 LUT 与字体 */
export async function probe(file: Blob, name: string): Promise<ProbedAsset> {
  const extension = name.split('.').pop()!.toLowerCase();
  const base: ProbedAsset = { type: 'image', mimeType: file.type, sizeBytes: file.size, durationMs: 0, width: 0, height: 0, fps: 0, hasAudio: false, codec: '' };
  if (!file.size) throw new MediaError('文件是空的');
  if (extension === 'cube') {
    if (file.size > 64 << 20 || !parseCube(await file.text())) throw new MediaError('不是有效的 .cube 调色文件');
    return { ...base, type: 'lut' };
  }
  if (FONTS.includes(extension)) return { ...base, type: 'font' };

  const info = await openMedia(file).catch((e: unknown) => { console.warn('解析失败', name, e); return null; });
  if (info?.video) {
    const { video, audio } = info;
    await checkVideo(file, video);
    const hasAudio = audio !== null && (await audioPlayable(audio));
    // 时长以画面为准；录屏等声音明显更长的文件保留完整声音
    const durationMs = Math.round(hasAudio && audio.durationMs - video.durationMs > 500 ? audio.durationMs : video.durationMs);
    return { ...base, type: 'video', mimeType: file.type || (info.container === 'matroska' ? 'video/x-matroska' : 'video/mp4'), durationMs: Math.max(1, durationMs), width: video.width, height: video.height, fps: video.fps, hasAudio, codec: video.codec, ...(audio && !hasAudio ? { warning: `浏览器无法解码它的 ${audio.codec} 声音，已只导入画面` } : {}) };
  }
  if (info?.audio && (await audioPlayable(info.audio))) return { ...base, type: 'audio', mimeType: file.type || 'audio/mpeg', durationMs: Math.max(1, Math.round(info.audio.durationMs)), hasAudio: true, codec: info.audio.codec };
  if (info?.unsupported.length) throw new MediaError(`不支持 ${info.unsupported.join('、')} 编码，请先转换为 H.264 / AAC`);

  const image = await loadImage(file);
  if (image) {
    const animated = image.durationMs > 0, result: ProbedAsset = { ...base, type: 'image', durationMs: image.durationMs, width: image.width, height: image.height, fps: animated ? Math.round((image.frames.length * 100_000) / image.durationMs) / 100 : 0 };
    for (const f of image.frames) f.bitmap.close();
    return result;
  }
  if (['heic', 'heif'].includes(extension) || /hei[cf]/.test(file.type)) throw new MediaError('浏览器无法读取 HEIC 照片，请先导出为 JPG');
  if (file.type.startsWith('image/')) throw new MediaError('图片已损坏或格式不受支持');
  // 其余声音格式（FLAC、OGG、AAC 等）由浏览器整段解码
  if (file.type.startsWith('audio/') || ['flac', 'ogg', 'oga', 'opus', 'aac', 'aif', 'aiff', 'm4a', 'mp3', 'wav'].includes(extension)) {
    const buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer()).catch(() => null);
    if (buffer) return { ...base, type: 'audio', durationMs: Math.max(1, Math.round(buffer.duration * 1000)), hasAudio: true, codec: extension };
    throw new MediaError('音频已损坏或格式不受支持');
  }
  throw new MediaError(file.type.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'm4v'].includes(extension) ? '视频已损坏或格式不受支持' : '不支持的文件格式');
}
