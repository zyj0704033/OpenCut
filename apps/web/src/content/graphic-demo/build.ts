import { catalog, createDraft, executeCommands, frameToMs, type AssetSchema, type Draft, type Graphic, type RawCall } from '@opencut/core';
import type { z } from 'zod';
import source from './media.json';

/**
 * 「动效示例」：四段画面由代码渲染而来，时刻都对着配音里的字。
 * 源码在 graphics/<名字>/，渲染好的透明画面在 public/content/graphic-demo/；都由 scripts/graphic-demo 生成。
 */
interface Voice { id: string; text: string; atMs: number; durationMs: number; words: { text: string; startMs: number; endMs: number }[] }
const media: { engineVersion: string; voices: Voice[]; graphics: { id: string; atMs: number }[] } = source;
const sources = import.meta.glob<string>('./graphics/*/*', { query: '?raw', import: 'default', eager: true });

export const GRAPHIC_DEMO_ID = 'draft_graphic_demo', GRAPHIC_DEMO_NAME = '动效示例 · 极光为什么变多了';
/** 封面与首次打开时播放头所在：柱子刚刚长满 */
export const graphicDemoCoverMs = 14_200;
const FPS = 30, END = 20_100, SUN = 4200, BACK = 15_400;
const [aurora, sun] = ['aurora.mp4', 'sun.mp4'] as const;
export const graphicDemoFiles: string[] = [aurora, sun, ...media.voices.map((v) => `${v.id}.opus`), ...media.graphics.map((g) => `${g.id}.webm`)];

type Settings = Pick<Graphic, 'width' | 'height' | 'fps' | 'durationMs' | 'props' | 'params'> & { title: string };
/** 时刻参数记住它对着配音里的哪个字，剪辑变动后才能重新对齐 */
function graphicSource(id: string, atMs: number, voiceIds: readonly string[]): { graphic: Graphic; title: string } {
  const prefix = `./graphics/${id}/`, { title, ...settings } = JSON.parse(sources[`${prefix}graphic.json`]!) as Settings;
  const files = Object.fromEntries(Object.entries(sources).filter(([path]) => path.startsWith(prefix) && !path.endsWith('/graphic.json')).map(([path, text]) => [path.slice(prefix.length), text]));
  const params = settings.params.map((p) => {
    const at = atMs + Number(settings.props[p.key]), i = p.type === 'time' ? media.voices.findIndex((v) => at >= v.atMs && at <= v.atMs + v.durationMs) : -1, voice = media.voices[i];
    if (!voice) return p;
    const from = voice.words.findIndex((w) => w.endMs > at - voice.atMs);
    return { ...p, anchor: { assetId: voiceIds[i]!, sourceMs: at - voice.atMs, text: voice.words.slice(Math.max(0, from)).map((w) => w.text).join('') || voice.text } };
  });
  return { title, graphic: { engine: 'remotion', engineVersion: media.engineVersion, files, ...settings, params } };
}

/** keys 为各文件存入素材库后的标识 */
export function graphicDemoCalls(keys: Readonly<Record<string, string>>, sizes: Readonly<Record<string, number>> = {}): RawCall[] {
  const calls: RawCall[] = [], push = (name: string, params: unknown): number => calls.push({ name, params }) - 1, ref = (index: number, field = 'clipId') => `$${index}.${field}`;
  const register = (asset: Partial<z.input<typeof AssetSchema>> & { name: string }, file: string) => ref(push('add_asset', { source: { kind: 'file', key: keys[file] ?? file }, sizeBytes: sizes[file] ?? 0, ...asset }), 'assetId');
  const picture = { type: 'video', mimeType: 'video/mp4', codec: 'avc1.64001f', width: 1280, height: 720, fps: FPS, folder: '示例画面' } as const;

  push('set_canvas', { ratio: '16:9', fps: FPS });
  const auroraId = register({ ...picture, name: '极光湖畔.mp4', durationMs: 6000, analysis: { description: '极光在雪山上空舞动，倒映在湖面', tags: ['极光', '星空', '湖'] } }, aurora);
  const sunId = register({ ...picture, name: '太阳黑子.mp4', durationMs: 11_600, analysis: { description: '贴近看一颗大黑子，随后镜头拉远，露出整片日面', tags: ['太阳', '黑子', '科普'] } }, sun);
  const spoken = media.voices.map((v) => register({ type: 'audio', name: `配音 ${v.text}`, mimeType: 'audio/ogg', codec: 'opus', durationMs: v.durationMs, hasAudio: true, folder: '示例配音', analysis: { language: 'zh', transcript: [{ startMs: 0, endMs: v.durationMs, text: v.text, words: v.words }] } }, `${v.id}.opus`));

  // ---------- 画面 ----------
  const main = (assetId: string, sourceStartMs: number, durationMs: number) => push('add_clip', { assetId, trackId: 'main', sourceStartMs, durationMs });
  const opening = main(auroraId, 0, SUN), middle = main(sunId, 0, BACK - SUN), ending = main(auroraId, 900, END - BACK);
  push('add_transition', { clipIds: [ref(opening)], resourceId: 'transition_dissolve', durationMs: 600 });
  push('add_transition', { clipIds: [ref(middle)], resourceId: 'transition_light_leak', durationMs: 700 });
  const pushIn = (index: number, from: number, to: number, durationMs: number) => push('add_keyframes', { clipId: ref(index), keyframes: [{ path: 'transform.scale', timeMs: 0, value: from, easing: 'easeInOut' }, { path: 'transform.scale', timeMs: durationMs, value: to }] });
  pushIn(opening, 1, 1.07, SUN); pushIn(ending, 1.1, 1.02, END - BACK);

  // ---------- 动效 ----------
  media.graphics.forEach(({ id, atMs }, i) => {
    const { graphic, title } = graphicSource(id, atMs, spoken);
    const assetId = register({ type: 'video', name: title, mimeType: 'video/webm', codec: 'vp09.00.10.08', durationMs: graphic.durationMs, width: graphic.width, height: graphic.height, fps: graphic.fps, folder: '动效', hasAlpha: true, graphic }, `${id}.webm`);
    push('add_clip', { assetId, atMs, trackId: i ? `$${calls.length - 2}.trackId` : 'new' });
  });
  // 片头和结尾的动效已经写出了这句话，只给中间两句配字幕
  push('add_captions', {
    captions: media.voices.slice(1, 3).map((v) => ({ startMs: v.atMs, endMs: v.atMs + v.durationMs, text: v.text, words: v.words.map((w) => ({ ...w, startMs: w.startMs + v.atMs, endMs: w.endMs + v.atMs })) })),
    y: 0.42, style: { fontSize: 4.6, bold: true, color: '#fff8ec', strokes: [], shadow: { color: '#1a0800', opacity: 0.85, blur: 0.3, distance: 0.03, angle: 90 } },
  });

  // ---------- 声音 ----------
  const volume = (index: number, value: number, rest = {}) => push('set_properties', { clipIds: [ref(index)], properties: { 'audio.volume': value, ...rest } });
  const music = push('add_clip', { assetId: 'music_ambient_space', atMs: 0, sourceStartMs: 2000, durationMs: END });
  volume(music, 0.4, { 'audio.fadeInMs': 500, 'audio.fadeOutMs': 1600 });
  spoken.forEach((assetId, i) => { volume(push('add_clip', { assetId, atMs: media.voices[i]!.atMs, trackId: i ? `$${calls.length - 2}.trackId` : 'new' }), 1.1); });
  const grow = media.graphics.find((g) => g.id === 'growth')!.atMs + 3095, land = media.graphics.find((g) => g.id === 'spot')!.atMs + 2650;
  const sounds: [string, number, number][] = [['sfx_shine', 900, 0.22], ['sfx_whoosh_soft', 6150, 0.24], ['sfx_pop', land, 0.5], ['sfx_whoosh_deep', 9200, 0.32], ...[0, 1, 2, 3].map((k): [string, number, number] => ['sfx_click', grow + 40 + k * 152, 0.6]), ['sfx_impact', grow + 640, 0.3]];
  for (const [assetId, atMs, value] of sounds) volume(push('add_clip', { assetId, atMs: frameToMs(Math.round((atMs * FPS) / 1000), FPS) }), value);

  // ---------- 导览标记 ----------
  const notes: [string, string, string, string][] = [
    ['title', '片头', '选中这段动效，在右侧改标题、颜色，画面会自动更新', '#7cffc4'],
    ['spot', '跟随标注', '圈和地球跟着镜头里的黑子走，大小按真实比例', '#9be8ff'],
    ['growth', '数据图表', '说到「涨」字时柱子开始往上摞，数据可以在右侧改', '#ffb52e'],
    ['south', '关键词', '每个字在说出口的那一刻印出来，一个比一个低', '#ff3e78'],
  ];
  for (const [id, name, note, color] of notes) push('add_marker', { timeMs: media.graphics.find((g) => g.id === id)!.atMs, name, note, color });
  push('set_cover', { timeMs: graphicDemoCoverMs });
  return calls;
}
export function buildGraphicDemo(keys: Readonly<Record<string, string>>, sizes?: Readonly<Record<string, number>>, createdAtMs = 0): Draft {
  const r = executeCommands(createDraft({ id: GRAPHIC_DEMO_ID, name: GRAPHIC_DEMO_NAME, createdAtMs, ratio: '16:9' }), graphicDemoCalls(keys, sizes), catalog);
  if (!r.ok) throw new Error(`动效示例无法生成：${r.error.message} ${r.error.path ?? ''}`);
  return r.draft;
}
