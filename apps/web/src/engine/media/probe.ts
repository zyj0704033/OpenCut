import { MediaError, type ProbedAsset } from '@/contracts';
import { readCube } from '@/engine/render/lut.ts';
import type { AudioTrack, VideoTrack } from './io/types.ts';
import { openMedia } from './io/open.ts';
import { BlobReader } from './io/reader.ts';
import { loadImage } from './video/images.ts';
import { VideoIndex, VideoStream } from './video/stream.ts';

const FONTS = ['ttf', 'otf', 'woff', 'woff2'];
const NAMES: [RegExp, string][] = [[/^hvc|^hev|HEVC/, 'HEVC (H.265)'], [/^avc/, 'H.264'], [/^av01/, 'AV1'], [/^vp09/, 'VP9'], [/^vp8/, 'VP8'], [/^mp4a/, 'AAC'], [/^mp3/, 'MP3'], [/^opus/, 'Opus'], [/^flac/, 'FLAC']];
const friendly = (codec: string) => NAMES.find(([r]) => r.test(codec))?.[1] ?? codec;

async function checkVideo(blob: Blob, track: VideoTrack): Promise<void> {
  const index = new VideoIndex(blob, track), name = friendly(track.codec);
  const { supported } = await VideoDecoder.isConfigSupported(index.config).catch(() => ({ supported: false }));
  if (!supported) throw new MediaError(`此电脑的浏览器无法解码 ${name} 视频，请先转换为 H.264`);
  // 真正解出一帧：参数看似正常但数据损坏的文件在此被发现
  const stream = new VideoStream(index, { ahead: 0 });
  try { if (!(await stream.get(0))) throw new MediaError('视频已损坏，无法解码'); } finally { stream.close(); }
}
async function audioPlayable(blob: Blob, track: AudioTrack): Promise<boolean> {
  if (track.pcm) return true;
  const config: AudioDecoderConfig = { codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels, ...(track.description ? { description: track.description } : {}) };
  if (!(await AudioDecoder.isConfigSupported(config).catch(() => null))?.supported) return false;
  // Vorbis 由浏览器整段解码
  if (track.codec === 'vorbis') return true;
  // 声明的编码可能与实际内容不符，真正解几个包才算数
  let failed = false, heard = 0;
  const decoder = new AudioDecoder({ output: (d) => { heard++; d.close(); }, error: () => { failed = true; } }), reader = new BlobReader(blob, 1 << 16), { packets } = track;
  try {
    decoder.configure(config);
    for (let i = 0; i < Math.min(8, packets.count) && !failed; i++) decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(packets.pts[i]!), data: await reader.read(packets.offset[i]!, packets.size[i]!) }));
    await decoder.flush();
  } catch { failed = true; } finally { if (decoder.state !== 'closed') decoder.close(); }
  return !failed && (heard > 0 || packets.count < 3);
}

/** 没拷贝完的文件，索引齐全而后面的数据不在。返回从哪一刻起缺失，完整则为 null */
function truncatedAt({ packets }: VideoTrack, size: number): number | null {
  let first = Infinity;
  for (let i = 0; i < packets.count; i++) if (packets.offset[i]! + packets.size[i]! > size && packets.pts[i]! < first) first = packets.pts[i]!;
  return first === Infinity ? null : Math.max(0, first / 1000);
}

/** 按文件内容识别类型；扩展名只用于 LUT 与字体 */
export async function probe(file: Blob, name: string): Promise<ProbedAsset> {
  const extension = name.split('.').pop()!.toLowerCase();
  const base: ProbedAsset = { type: 'image', mimeType: file.type, sizeBytes: file.size, durationMs: 0, width: 0, height: 0, fps: 0, hasAudio: false, codec: '' };
  if (!file.size) throw new MediaError('文件是空的');
  if (extension === 'cube') {
    const lut = file.size > 64 << 20 ? { error: '文件太大' } : readCube(await file.text());
    if ('error' in lut) throw new MediaError(`无效的 LUT：${lut.error}`);
    return { ...base, type: 'lut' };
  }
  if (FONTS.includes(extension)) return { ...base, type: 'font' };

  const info = await openMedia(file).catch((e: unknown) => { console.warn('解析失败', name, e); return null; });
  if (info?.video) {
    const { video, audio } = info;
    await checkVideo(file, video);
    const cutAt = truncatedAt(video, file.size);
    const hasAudio = audio !== null && (await audioPlayable(file, audio)), silent = hasAudio ? '' : audio ? friendly(audio.codec) : info.unsupportedAudio.join('、');
    // 时长以画面为准；录屏等声音明显更长的文件保留完整声音
    const durationMs = Math.round(hasAudio && audio.durationMs - video.durationMs > 500 ? audio.durationMs : video.durationMs);
    return { ...base, type: 'video', mimeType: file.type || (info.container === 'matroska' ? 'video/x-matroska' : 'video/mp4'), durationMs: Math.max(1, durationMs), width: video.width, height: video.height, fps: video.fps, hasAudio, codec: video.codec, ...(video.alpha ? { hasAlpha: true } : {}), ...(cutAt !== null ? { warning: `文件不完整，${(cutAt / 1000).toFixed(1)} 秒之后的画面缺失，会停在最后一帧。请重新拷贝或下载原文件` } : silent ? { warning: `浏览器无法解码它的 ${silent} 声音，只导入了画面。需要声音时，请先把文件的音频转换为 AAC` } : {}) };
  }
  if (info?.audio && (await audioPlayable(file, info.audio))) return { ...base, type: 'audio', mimeType: file.type || 'audio/mpeg', durationMs: Math.max(1, Math.round(info.audio.durationMs)), hasAudio: true, codec: info.audio.codec };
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
