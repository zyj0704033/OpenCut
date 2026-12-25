/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { mkdtempSync, openAsBlob, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { Mp4Muxer, WebmMuxer, av1Config, frameTimebase, type AudioFormat } from '@/engine/media/io/mux.ts';
import { openMedia } from '@/engine/media/io/open.ts';
import { openMemorySink } from '@/engine/media/io/sink.ts';

vi.setConfig({ testTimeout: 60_000 });
const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static') as string, ffprobe = (require('ffprobe-static') as { path: string }).path;
const fixtures = join(import.meta.dirname, '../../../../tests/fixtures/media');
const dir = mkdtempSync(join(tmpdir(), 'opencut-containers-'));
const at = (name: string) => join(dir, name);
const ff = (...args: string[]) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args]);
type ProbedPacket = { codec_type: string; pts_time: string; duration_time?: string; size: string; pos: string; flags: string };
const packetsOf = (file: string) => (JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_packets', '-of', 'json', file], { maxBuffer: 1 << 28 }).toString()) as { packets: ProbedPacket[] }).packets;
const probe = (file: string) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file]).toString()) as { streams: { codec_type: string; codec_name: string; nb_read_frames: string; r_frame_rate: string; duration?: string }[]; format: { duration: string } };
const source = join(fixtures, 'counter.mov');

beforeAll(() => {
  ff('-i', source, '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof+delay_moov', at('fragmented.mp4'));
  ff('-i', source, '-t', '2', '-c:v', 'copy', '-c:a', 'pcm_s24be', at('pcm.mov'));
  ff('-i', source, '-t', '2', '-c:v', 'copy', '-c:a', 'libopus', at('opus.mp4'));
  ff('-i', source, '-t', '2', '-c:v', 'copy', '-c:a', 'libmp3lame', at('mp3.mp4'));
  ff('-i', source, '-t', '1', '-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libvorbis', '-live', '1', at('live.webm'));
  ff('-ss', '1.5', '-i', source, '-c', 'copy', at('trimmed.mp4'));
  const fading = ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=1,format=yuva420p,fade=t=in:d=1:alpha=1'];
  ff(...fading, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', at('alpha9.webm'));
  ff(...fading, '-c:v', 'libvpx', '-auto-alt-ref', '0', '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', '-color_range', 'pc', '-colorspace', 'bt709', at('alpha8.webm'));
  ff('-i', at('alpha9.webm'), '-c', 'copy', '-metadata:s:v:0', 'alpha_mode=0', at('plain9.webm'));
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true }));

describe('解封装与 ffprobe 逐包一致', () => {
  const files = ['counter.mp4', 'counter.mov', 'counter.mkv', 'vp9.webm', 'vfr.mp4', 'rotated.mp4', 'long-gop.mp4', 'music.mp3'].map((f) => join(fixtures, f));
  for (const file of [...files, ...['fragmented.mp4', 'opus.mp4', 'mp3.mp4', 'live.webm', 'trimmed.mp4'].map(at)]) {
    test(file.split('/').pop()!, async () => {
      const info = (await openMedia(await openAsBlob(file)))!, expected = packetsOf(file);
      for (const kind of ['video', 'audio'] as const) {
        const track = info[kind], reference = expected.filter((p) => p.codec_type === kind);
        if (!track) { expect(reference).toHaveLength(0); continue; }
        const { packets } = track, trimmed = file.endsWith('trimmed.mp4') && kind === 'video';
        expect(packets.count).toBe(reference.length);
        // 旧版 ffprobe 不报告块内头部长度，MKV 只比对大小
        reference.forEach((r, i) => {
          expect(packets.size[i]).toBe(Number(r.size));
          if (info.container === 'mp4') expect(packets.offset[i]).toBe(Number(r.pos));
          if (!trimmed && info.container !== 'mp3') expect(Math.abs(packets.pts[i]! - Number(r.pts_time) * 1e6), `第 ${i} 包时间`).toBeLessThan(1600);
          if (kind === 'video') expect(Boolean(packets.key[i])).toBe(r.flags.includes('K'));
        });
      }
    });
  }
  test('透明 WebM：逐包取出另一路码流，内容与 ffmpeg 写入的一致', async () => {
    for (const name of ['alpha9.webm', 'alpha8.webm']) {
      const blob = await openAsBlob(at(name)), video = (await openMedia(blob))!.video!, alpha = video.alpha!;
      expect(alpha.codec).toBe(name === 'alpha9.webm' ? 'vp09.00.51.08' : 'vp8');
      expect(alpha.size).toHaveLength(30); expect(alpha.key[0]).toBe(1);
      expect([...alpha.size].every((s) => s > 0)).toBe(true);
      // 把透明通道单独封装成 IVF 交给 ffmpeg 解码：亮度应随淡入逐帧升高
      const ivf: Buffer[] = [], head = Buffer.alloc(32);
      head.write('DKIF'); head.writeUInt16LE(32, 6); head.write(name === 'alpha9.webm' ? 'VP90' : 'VP80', 8); head.writeUInt16LE(160, 12); head.writeUInt16LE(90, 14); head.writeUInt32LE(30, 16); head.writeUInt32LE(1, 20); head.writeUInt32LE(30, 24);
      ivf.push(head);
      for (let i = 0; i < 30; i++) { const h = Buffer.alloc(12), d = Buffer.from(await blob.slice(alpha.offset[i]!, alpha.offset[i]! + alpha.size[i]!).arrayBuffer()); h.writeUInt32LE(d.length, 0); h.writeUInt32LE(i, 4); ivf.push(h, d); }
      const gray = execFileSync(ffmpeg, ['-v', 'error', '-f', 'ivf', '-i', '-', '-vf', 'extractplanes=y,crop=1:1:80:45', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { input: Buffer.concat(ivf) });
      expect(gray).toHaveLength(30);
      gray.forEach((v, i) => expect(Math.abs(v - (255 * i) / 30), `${name} 第 ${i} 帧`).toBeLessThan(12));
    }
  });
  test('透明 WebM：颜色信息与未声明透明的文件', async () => {
    const color = async (name: string) => (await openMedia(await openAsBlob(at(name))))!.video!;
    expect((await color('alpha8.webm')).color).toMatchObject({ matrix: 'bt709', fullRange: true });
    expect((await color('alpha9.webm')).color).toMatchObject({ matrix: 'smpte170m', fullRange: false });
    expect((await color('plain9.webm')).alpha).toBeUndefined();
    const plain = (await openMedia(await openAsBlob(join(fixtures, 'vp9.webm'))))!.video!;
    expect(plain.alpha).toBeUndefined(); expect(plain.color).toBeUndefined();
  });
  test('PCM 按块合并，总采样数不变', async () => {
    const { audio } = (await openMedia(await openAsBlob(at('pcm.mov'))))!;
    expect(audio).toMatchObject({ codec: 'pcm', pcm: { bits: 24, bigEndian: true }, durationMs: 2000 });
    expect(audio!.packets.size.reduce((a, b) => a + b, 0)).toBe(2 * 48000 * 3);
  });
  test('毫秒精度的容器中，连续声音包的时刻严格衔接', async () => {
    for (const f of ['vp9.webm', 'counter.mkv']) {
      const { pts, duration, count } = (await openMedia(await openAsBlob(join(fixtures, f))))!.audio!.packets;
      for (let i = 1; i < count; i++) expect(Math.abs(pts[i]! - pts[i - 1]! - duration[i - 1]!)).toBeLessThan(0.01);
    }
  });
  test('旋转、时长与帧率', async () => {
    const open = async (f: string) => (await openMedia(await openAsBlob(join(fixtures, f))))!.video!;
    expect(await open('rotated.mp4')).toMatchObject({ width: 360, height: 640, rotation: 90, fps: 30 });
    expect(await open('sixty.mp4')).toMatchObject({ durationMs: 3000, fps: 60 });
    expect(await open('vfr.mp4')).toMatchObject({ fps: 30 });
    expect((await open('counter.mkv')).fps).toBe(30);
  });
  test('认不出的声音编码单独列出，画面照常；有另一条能用的音轨时改用它', async () => {
    for (const f of ['ac3.mp4', 'ac3.mkv']) { ff('-i', source, '-t', '1', '-c:v', 'copy', '-c:a', 'ac3', at(f)); const info = (await openMedia(await openAsBlob(at(f))))!; expect(info).toMatchObject({ audio: null, unsupportedAudio: [f.endsWith('mkv') ? 'AC3' : 'AC-3'] }); expect(info.video!.packets.count).toBeGreaterThan(20); }
    ff('-i', source, '-t', '1', '-map', '0:v', '-map', '0:a', '-map', '0:a', '-c:v', 'copy', '-c:a:0', 'ac3', '-c:a:1', 'aac', at('two.mov'));
    expect((await openMedia(await openAsBlob(at('two.mov'))))!.audio!.codec).toBe('mp4a.40.2');
  });
  test('损坏或无关文件返回 null，截断文件不抛错', async () => {
    expect(await openMedia(await openAsBlob(join(fixtures, 'broken.mp4')))).toBeNull();
    expect(await openMedia(await openAsBlob(join(fixtures, 'photo.jpg')))).toBeNull();
    for (const f of ['counter.mkv', 'music.mp3', 'fragmented.mp4']) {
      const blob = await openAsBlob(f === 'fragmented.mp4' ? at(f) : join(fixtures, f));
      const info = await openMedia(blob.slice(0, Math.floor(blob.size / 2)));
      expect((info!.video ?? info!.audio)!.packets.count).toBeGreaterThan(20);
    }
  });
});

async function remux(file: string, kind: 'mp4' | 'webm', out: string): Promise<void> {
  const blob = await openAsBlob(file), info = (await openMedia(blob))!, { video, audio } = info, sink = openMemorySink();
  const priming = audio ? Math.round((-audio.packets.pts[0]! / 1e6) * audio.sampleRate) : 0;
  const format: AudioFormat | null = audio && { codec: audio.codec === 'opus' ? 'opus' : 'aac', description: audio.description!, sampleRate: audio.sampleRate, channels: audio.channels, priming };
  const options = { expectedMs: video?.durationMs ?? audio!.durationMs, audio: format, video: video && { codec: video.codec, description: video.description, width: video.codedWidth, height: video.codedHeight, ...frameTimebase(video.fps), color: { primaries: 1, transfer: 1, matrix: 1, fullRange: false } } };
  const muxer = kind === 'mp4' ? new Mp4Muxer(sink, options) : new WebmMuxer(sink, options);
  const read = async (t: NonNullable<typeof video | typeof audio>, i: number, shift: number) => ({ data: new Uint8Array(await blob.slice(t.packets.offset[i], t.packets.offset[i]! + t.packets.size[i]!).arrayBuffer()), pts: t.packets.pts[i]! + shift, duration: t.packets.duration[i]!, key: t.packets.key[i] === 1 });
  if (video) for (let i = 0; i < video.packets.count; i++) await muxer.addVideo(await read(video, i, 0));
  if (audio) for (let i = 0; i < audio.packets.count; i++) await muxer.addAudio(await read(audio, i, -audio.packets.pts[0]!));
  await muxer.finish(Math.round((options.expectedMs / 1000) * (audio?.sampleRate ?? 48000)));
  writeFileSync(out, new Uint8Array(await (await sink.close('')).arrayBuffer()));
}
const pcm = (file: string) => { const b = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 }); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
/** 第一次响声的采样位置 */
const onset = (s: Float32Array, from: number) => { for (let i = from; i < s.length; i++) if (Math.abs(s[i]!) > 0.05) return i; return -1; };

describe('封装', () => {
  test('MP4：帧数、时长精确，AAC 预热被编辑列表扣除，带重排帧', async () => {
    await remux(join(fixtures, 'counter.mp4'), 'mp4', at('out.mp4'));
    const p = probe(at('out.mp4')), [video, audio] = p.streams;
    expect(video).toMatchObject({ codec_name: 'h264', nb_read_frames: '180', r_frame_rate: '30/1' });
    expect([Number(video!.duration), Number(audio!.duration)]).toEqual([6, 6]);
    const a = pcm(join(fixtures, 'counter.mp4')), b = pcm(at('out.mp4'));
    expect(onset(b, 24000)).toBe(onset(a, 24000));
    // 文件头在数据之前，网页可边下边播
    expect(await (await openAsBlob(at('out.mp4'))).slice(0, 60).text()).toContain('moov');
    const pts = async (file: string) => [...(await openMedia(await openAsBlob(file)))!.video!.packets.pts].map(Math.round);
    expect(await pts(at('out.mp4'))).toEqual(await pts(join(fixtures, 'counter.mp4')));
  });
  test('HEVC 与 AV1 可封装进 MP4', async () => {
    ff('-i', source, '-t', '1', '-an', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=none', at('hevc.mp4'));
    await remux(at('hevc.mp4'), 'mp4', at('hevc-out.mp4'));
    expect(probe(at('hevc-out.mp4')).streams[0]).toMatchObject({ codec_name: 'hevc', nb_read_frames: '30', r_frame_rate: '30/1' });
    // 序列头 OBU（类型 1，带长度）应原样放入配置
    const header = new Uint8Array([0x0a, 3, 1, 2, 3]), config = av1Config('av01.0.08M.08', new Uint8Array([0x12, 0, ...header, 0x32, 1, 0]));
    expect([...config]).toEqual([0x81, 8, 0x0c, 0, ...header]);
  });
  test('纯音频 M4A', async () => {
    await remux(join(fixtures, 'tone.m4a'), 'mp4', at('out.m4a'));
    expect(probe(at('out.m4a'))).toMatchObject({ streams: [{ codec_name: 'aac' }], format: { duration: '5.000000' } });
    expect(Math.abs(pcm(at('out.m4a')).length - 240000)).toBeLessThan(1025);
  });
  test('WebM：帧数、时长、Opus 延迟', async () => {
    await remux(join(fixtures, 'vp9.webm'), 'webm', at('out.webm'));
    const p = probe(at('out.webm'));
    expect(p.streams[0]).toMatchObject({ codec_name: 'vp9', nb_read_frames: '120', r_frame_rate: '30/1' });
    expect(Math.abs(Number(p.format.duration) - 4)).toBeLessThan(0.002);
    const a = pcm(join(fixtures, 'vp9.webm')), b = pcm(at('out.webm'));
    expect(Math.abs(onset(b, 24000) - onset(a, 24000))).toBeLessThan(50);
    ff('-ss', '3', '-i', at('out.webm'), '-frames:v', '1', at('seek.png'));
  });
});
