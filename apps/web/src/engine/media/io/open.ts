import { demuxMp3, demuxWav } from './audio-demux.ts';
import { demuxMatroska } from './mkv-demux.ts';
import { demuxMp4 } from './mp4-demux.ts';
import { fourcc } from './reader.ts';
import type { MediaInfo } from './types.ts';

/** 按文件内容（而非扩展名）识别容器并建立索引；不认识时返回 null */
export async function openMedia(blob: Blob): Promise<MediaInfo | null> {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (head.length < 12) return null;
  const start = fourcc(head, 0), type = fourcc(head, 4);
  let info: MediaInfo | null;
  if (start === '\x1aE\xdf\xa3') info = await demuxMatroska(blob);
  else if (['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot', 'styp'].includes(type)) info = await demuxMp4(blob);
  else if (start === 'RIFF' || start === 'RF64') info = await demuxWav(blob);
  else if (start.startsWith('ID3') || head[0] === 0xff) info = await demuxMp3(blob);
  else return null;
  if (!info) return null;
  // 整体从 0 开始：有些录制文件的时间戳起点很大
  const tracks = [info.video, info.audio].filter((t) => t !== null);
  const start0 = Math.min(...tracks.map((t) => { let m = Infinity; for (let i = 0; i < Math.min(64, t.packets.count); i++) m = Math.min(m, t.packets.pts[i]!); return m; }));
  if (start0 > 0 && Number.isFinite(start0)) for (const t of tracks) { for (let i = 0; i < t.packets.count; i++) t.packets.pts[i]! -= start0; t.durationMs -= start0 / 1000; }
  return info;
}
