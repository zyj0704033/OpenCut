import { audioAssetOf, catalog, createDraft, executeCommands, frameToMs, type AssetSchema, type Draft, type RawCall } from '@opencut/core';
import type { z } from 'zod';
import source from './media.json';

/** 示例短片「一日」。画面由 scripts/demo 的着色器算出，配乐、音效与旁白也都是生成的；这里只是一组普通的编辑命令。 */
interface Voice { id: string; text: string; beat: number; durationMs: number; words: { text: string; startMs: number; endMs: number }[] }
const media: { clips: { id: string; name: string; description: string; tags: string[]; durationMs: number }[]; voices: Voice[] } = source;

export const DEMO_ID = 'draft_demo', DEMO_NAME = '示例短片 · 一日';
export const demoFiles: string[] = [...media.clips.map((c) => `${c.id}.mp4`), ...media.voices.map((v) => `${v.id}.opus`)];

const DEMO_COVER_BEAT = 5, FPS = 30, BEAT = 20, MUSIC = 'music_cinematic_rise';
/** 配乐 90 BPM，一拍恰好 20 帧，所有剪切点都落在拍上 */
const at = (beat: number) => frameToMs(Math.round(beat * BEAT), FPS);
/** 封面画面所在时刻，首次打开时播放头也停在这里 */
export const demoCoverMs = at(DEMO_COVER_BEAT);
const span = (beat: number, beats: number) => ({ atMs: at(beat), durationMs: at(beat + beats) - at(beat) });

type ClipId = 'clouds' | 'ocean' | 'city' | 'aurora' | 'planet' | 'crane';
/** keys 为各文件存入素材库后的标识 */
export function demoCalls(keys: Readonly<Record<string, string>>, sizes: Readonly<Record<string, number>> = {}): RawCall[] {
  const calls: RawCall[] = [], push = (name: string, params: unknown): number => calls.push({ name, params }) - 1;
  const ref = (index: number, field = 'clipId') => `$${index}.${field}`;
  const set = (index: number, properties: Record<string, number | boolean | string>) => push('set_properties', { clipIds: [ref(index)], properties });
  const keys_ = (index: number, path: string, points: [beat: number, value: number, easing?: string][]) => push('add_keyframes', { clipId: ref(index), keyframes: points.map(([beat, value, easing = 'easeInOut']) => ({ path, timeMs: at(beat), value, easing })) });
  const animate = (index: number, slot: 'in' | 'out' | 'loop', resourceId: string, durationMs: number) => push('set_animation', { clipIds: [ref(index)], slot, resourceId, durationMs });

  push('set_canvas', { ratio: '16:9', fps: FPS });
  const assets = {} as Record<ClipId, string>;
  const register = (asset: Partial<z.input<typeof AssetSchema>> & { name: string }, file: string) => ref(push('add_asset', { source: { kind: 'file', key: keys[file] ?? file }, sizeBytes: sizes[file] ?? 0, ...asset }), 'assetId');
  for (const c of media.clips) assets[c.id as ClipId] = register({ type: 'video', name: c.name, mimeType: 'video/mp4', codec: 'avc1.64001f', durationMs: c.durationMs, width: 1280, height: 720, fps: FPS, folder: '示例画面', analysis: { description: c.description, tags: c.tags } }, `${c.id}.mp4`);
  const { voices } = media;
  const spoken = voices.map((v) => register({ type: 'audio', name: `旁白 ${v.text}`, mimeType: 'audio/ogg', codec: 'opus', durationMs: v.durationMs, hasAudio: true, folder: '示例旁白', analysis: { language: 'zh', transcript: [{ startMs: 0, endMs: v.durationMs, text: v.text, words: v.words }] } }, `${v.id}.opus`));

  // ---------- 主轨 ----------
  const main = (id: ClipId, beats: number, fromMs = 0) => push('add_clip', { assetId: assets[id], trackId: 'main', sourceStartMs: fromMs, durationMs: at(beats) });
  const clouds = main('clouds', 8), ocean = main('ocean', 8, 300);
  // 曲线变速：冲进街道 → 慢下来看霓虹 → 再冲出去，之后裁到整 8 拍
  const city = push('add_clip', { assetId: assets.city, trackId: 'main' });
  push('set_speed', { clipIds: [ref(city)], points: [{ x: 0, rate: 2.4 }, { x: 0.24, rate: 2.4 }, { x: 0.36, rate: 0.45 }, { x: 0.56, rate: 0.45 }, { x: 0.7, rate: 2.4 }, { x: 1, rate: 2.4 }] });
  push('trim_clip', { clipId: ref(city), endMs: at(24) });
  const aurora = main('aurora', 8), planet = main('planet', 8, at(2));
  // 高潮：每两拍一个镜头
  const cuts: [ClipId, number, string][] = [['ocean', 3000, '剪辑'], ['city', 4600, '转场'], ['clouds', 2600, '调色'], ['aurora', 3000, '特效'], ['planet', 5200, '蒙版'], ['ocean', 1200, '抠像'], ['city', 1500, '变速'], ['clouds', 4500, 'AI']];
  const quick = cuts.map(([id, from]) => main(id, 2, from));
  const finale = main('aurora', 8, 500);

  const transition = (clip: number, resourceId: string, durationMs: number) => push('add_transition', { clipIds: [ref(clip)], resourceId, durationMs });
  transition(clouds, 'transition_light_leak', 1000); transition(ocean, 'transition_whip', 500); transition(city, 'transition_burn_in', 900);
  transition(planet, 'transition_flash', 500); transition(quick[1]!, 'transition_cube', 500); transition(quick[7]!, 'transition_dissolve', 900);

  // 推拉镜头
  keys_(clouds, 'transform.scale', [[0, 1.14], [8, 1.02]]);
  keys_(planet, 'transform.scale', [[0, 1], [8, 1.12]]);
  for (const [i, clip] of quick.entries()) keys_(clip, 'transform.scale', i % 2 ? [[0, 1.16, 'easeOut'], [2, 1.02]] : [[0, 1.02, 'easeOut'], [2, 1.16]]);

  // 单个片段的滤镜、调色与特效
  push('set_filter', { clipIds: [ref(ocean)], resourceId: 'filter_golden_hour', intensity: 0.22 });
  push('set_color', { clipIds: [ref(clouds)], basic: { contrast: 8, vibrance: 14, clarity: 10 }, wheels: { shadows: { hue: 225, strength: 14 }, highlights: { hue: 32, strength: 12 } } });
  push('set_filter', { clipIds: [ref(quick[1]!)], resourceId: 'filter_cyberpunk', intensity: 0.8 });
  push('add_effect', { clipIds: [ref(quick[3]!)], resourceId: 'effect_kaleidoscope' });
  push('set_reversed', { clipIds: [ref(quick[7]!)], reversed: true });

  // ---------- 画中画 ----------
  // 绿幕纸鹤：色度抠图 + 位移、缩放、旋转关键帧，横穿两个镜头
  const crane = push('add_clip', { assetId: assets.crane, trackId: 'new', ...span(4, 8.6) });
  push('set_chroma_key', { clipIds: [ref(crane)], chromaKey: { color: '#00b83d', similarity: 0.42, smoothness: 0.12, spill: 0.7 } });
  keys_(crane, 'transform.x', [[0, -0.72, 'linear'], [8.6, 0.74]]);
  keys_(crane, 'transform.y', [[0, 0.16], [2.6, -0.13], [5.4, 0.05], [8.6, -0.3]]);
  keys_(crane, 'transform.scale', [[0, 0.34], [4.3, 0.62], [8.6, 0.42]]);
  keys_(crane, 'transform.rotation', [[0, -8], [3, 4], [6, -5], [8.6, -14]]);
  // 蒙版关键帧自制转场：圆形从星空中展开，放大到铺满，正好接上主轨的行星
  const portal = push('add_clip', { assetId: assets.planet, trackId: 'overlay', ...span(30, 2) });
  push('set_mask', { clipIds: [ref(portal)], mask: { resourceId: 'mask_circle', width: 0.02, height: 0.035, feather: 0.06 } });
  keys_(portal, 'mask.width', [[0, 0.02, 'easeIn'], [2, 1.3]]); keys_(portal, 'mask.height', [[0, 0.035, 'easeIn'], [2, 2.3]]);
  // 四宫格调色对比，合成一个复合片段后整体加动画
  const looks: [number, number, string][] = [[-0.25, -0.25, 'filter_teal_orange'], [0.25, -0.25, 'filter_infrared'], [-0.25, 0.25, 'filter_noir'], [0.25, 0.25, 'filter_duo_pink_blue']];
  const tiles = looks.map(([x, y, filter]) => {
    const tile = push('add_clip', { assetId: assets.clouds, trackId: 'new', ...span(44, 2), sourceStartMs: 2600 });
    set(tile, { 'transform.x': x, 'transform.y': y, 'transform.scale': 0.488 });
    push('set_filter', { clipIds: [ref(tile)], resourceId: filter, intensity: 1 });
    return tile;
  });
  const grid = push('create_compound', { clipIds: tiles.map((t) => ref(t)), name: '四宫格调色' });
  animate(grid, 'in', 'anim_zoom_down_in', 350);
  // 星形蒙版里的海面叠在行星上
  const badge = push('add_clip', { assetId: assets.ocean, trackId: 'overlay', ...span(48, 2), sourceStartMs: 4200 });
  push('set_mask', { clipIds: [ref(badge)], mask: { resourceId: 'mask_star', width: 0.5, height: 0.86, feather: 0.02 } });
  // 第二个蒙版与星形重叠处互相抵消，拼成一枚徽章
  push('add_mask', { clipIds: [ref(badge)], mask: { resourceId: 'mask_circle', mode: 'exclude', width: 0.33, height: 0.587, feather: 0.01 } });
  keys_(badge, 'mask.rotation', [[0, -24], [2, 16]]); animate(badge, 'in', 'anim_bounce_in', 400);
  const bird = push('add_clip', { assetId: assets.crane, trackId: 'overlay', ...span(50, 2), sourceStartMs: 2000 });
  push('set_chroma_key', { clipIds: [ref(bird)], chromaKey: { color: '#00b83d', similarity: 0.42, smoothness: 0.12, spill: 0.7 } });
  set(bird, { 'transform.scale': 0.95, 'transform.x': 0.2, 'transform.y': -0.04 }); animate(bird, 'in', 'anim_slide_left_in', 450);

  // ---------- 全局画面 ----------
  push('add_filter_clip', { ...span(16, 8), resourceId: 'filter_neon_night', intensity: 0.35 });
  const grade = push('add_adjustment_clip', span(24, 16));
  push('set_color', { clipIds: [ref(grade)], basic: { contrast: 10, saturation: 8, vignette: 18 } });
  push('add_effect_clip', { ...span(0, 2.5), resourceId: 'effect_bars_open' });
  push('add_effect_clip', { ...span(18.5, 3), resourceId: 'effect_bloom', params: { intensity: 0.35 } });
  push('add_effect_clip', { ...span(52, 2), resourceId: 'effect_speed_lines', params: { intensity: 0.5 } });
  push('add_effect_clip', { ...span(54, 2), resourceId: 'effect_data_glitch', params: { intensity: 0.35 } });
  push('add_effect_clip', { ...span(0, 40), resourceId: 'effect_film_grain', params: { intensity: 0.16 } });

  // ---------- 文字 ----------
  const title = push('add_text', { ...span(1.4, 5.8), content: '一日', style: { fontId: 'font_serif_black', fontSize: 27, letterSpacing: 0.42, shadow: { color: '#3b1d10', opacity: 0.55, blur: 0.3, distance: 0.03, angle: 90 } }, y: 0.02 });
  // 文字样式也能打关键帧：字距从开阔慢慢收拢
  keys_(title, 'text.style.letterSpacing', [[0, 1.1, 'easeOut'], [4.4, 0.42]]);
  animate(title, 'in', 'text_anim_spread_in', 1500); animate(title, 'out', 'text_anim_blur_out', 700);
  const english = push('add_text', { ...span(2.4, 4.8), content: 'ONE DAY', style: { fontId: 'font_cinzel', fontSize: 5.4, letterSpacing: 0.9, shadow: { color: '#3b1d10', opacity: 0.7, blur: 0.4, distance: 0.04, angle: 90 } }, y: 0.22 });
  animate(english, 'in', 'text_anim_fade_in', 900); animate(english, 'out', 'text_anim_fade_out', 600);
  const places: [number, string, string][] = [[9.5, '海岸线', '18:20 · 落日'], [17.5, '市中心', '23:40 · 小雨'], [25.5, '北纬 69 度', '02:15 · 极光'], [33.5, '环带行星', '没有时区']];
  for (const [beat, place, note] of places) push('add_text', { ...span(beat, 5), templateId: 'template_lower_location', templateSlots: [place, note], x: -0.33, y: 0.25, scale: 0.95 });
  cuts.forEach(([, , word], i) => {
    const text = push('add_text', { ...span(40 + i * 2, 2), content: word, presetId: word === 'AI' ? 'style_aurora' : 'style_white_outline', style: { fontId: 'font_smiley', fontSize: word === 'AI' ? 34 : 26, strokes: [], shadow: { color: '#000000', opacity: 0.55, blur: 0.18, distance: 0.05, angle: 60 } } });
    animate(text, 'in', 'text_anim_slam_in', 260); animate(text, 'out', 'text_anim_burst_out', 220);
  });
  const ending = push('add_text', { ...span(57, 6.6), content: '现在，换你来剪', style: { fontId: 'font_smiley', fontSize: 15, letterSpacing: 0.06, gradient: { angle: 90, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#9ff5e8' }] }, glow: { color: '#2fd6c3', intensity: 0.5, radius: 0.5 } }, y: -0.05 });
  animate(ending, 'in', 'text_anim_blur_in', 1100); animate(ending, 'out', 'text_anim_blur_out', 700); animate(ending, 'loop', 'text_anim_shine', 2600);
  const sub = push('add_text', { ...span(58.5, 5.1), content: '点开任意片段，看看它是怎么做的', style: { fontSize: 5, letterSpacing: 0.12, color: '#f2fbfb', shadow: { color: '#000000', opacity: 0.5, blur: 0.3, distance: 0.03, angle: 90 } }, y: 0.12 });
  animate(sub, 'in', 'text_anim_fade_in', 800); animate(sub, 'out', 'text_anim_fade_out', 600);
  if (voices.length) push('add_captions', {
    captions: voices.map((v) => ({ startMs: at(v.beat), endMs: at(v.beat) + v.durationMs, text: v.text, words: v.words.map((w) => ({ ...w, startMs: w.startMs + at(v.beat), endMs: w.endMs + at(v.beat) })) })),
    y: 0.4, highlight: { mode: 'fill', color: '#5ff0df' }, style: { fontSize: 6, bold: true, strokes: [{ color: '#04211d', width: 0.1, opacity: 0.85 }], shadow: { color: '#000000', opacity: 0.5, blur: 0.25, distance: 0.04, angle: 90 } },
  });
  // ---------- 贴纸 ----------
  push('add_sticker', { ...span(44, 2), resourceId: 'sticker_neon_frame' });
  push('add_sticker', { ...span(54, 2), resourceId: 'sticker_sparkles', x: 0.2, y: -0.2, scale: 1.1 });
  push('add_sticker', { ...span(60, 3.6), resourceId: 'sticker_hand_click', x: 0.27, y: 0.16, scale: 0.55 });

  // ---------- 声音 ----------
  const music = push('add_clip', { assetId: MUSIC, atMs: 0, sourceStartMs: at(24), durationMs: at(64) });
  push('set_beats', { clipId: ref(music), beatsMs: audioAssetOf(catalog.getOf('music', MUSIC)!).analysis!.beatsMs! });
  set(music, { 'audio.fadeInMs': 600, 'audio.fadeOutMs': 2400 });
  // 旁白时压低配乐，高潮放开
  keys_(music, 'audio.volume', [[0, 0.62], [6.5, 0.62], [8, 0.42], [37, 0.42], [40, 0.95], [55, 0.95], [58, 0.6], [64, 0.6]]);
  spoken.forEach((assetId, i) => { const voice = push('add_clip', { assetId, atMs: at(voices[i]!.beat), trackId: i ? `$${calls.length - 2}.trackId` : 'new' }); set(voice, { 'audio.volume': 1.5 }); });
  const sounds: [string, number, number, number?][] = [['sfx_whoosh_deep', 7.2, 0.6], ['sfx_ocean', 8, 0.22, 7.8], ['sfx_whoosh_fast', 15.5, 0.8], ['sfx_whoosh_fast', 17.6, 0.45], ['sfx_shine', 23.4, 0.5], ['sfx_riser', 35.2, 0.55], ['sfx_impact', 40, 0.75], ['sfx_whoosh_double', 43.3, 0.4], ['sfx_impact', 48, 0.5], ['sfx_glitch', 54, 0.55], ['sfx_braam', 56, 0.5]];
  for (const [id, beat, volume, beats] of sounds) set(push('add_clip', { assetId: id, atMs: at(beat), ...(beats ? { durationMs: at(beats) } : {}) }), { 'audio.volume': volume, ...(id === 'sfx_ocean' ? { 'audio.fadeInMs': 800, 'audio.fadeOutMs': 1200 } : {}) });

  // ---------- 导览标记 ----------
  const notes: [number, string, string, string][] = [[1.4, '字距动画', '标题的字距打了关键帧，字体、颜色旁的菱形都可以点', '#5ff0df'], [4, '绿幕抠像', '纸鹤片段：色度抠图，位置、缩放、旋转都打了关键帧', '#ff7a45'], [16, '曲线变速', '城市片段：在右侧「变速」里看速度曲线', '#4fb8ff'], [30, '蒙版转场', '圆形蒙版的宽高关键帧，放大后无缝接到下一镜头', '#b18bff'], [40, '卡点混剪', '每两拍一个镜头，剪切点吸附在节拍上', '#ffd84d'], [44, '复合片段', '双击「四宫格调色」进入内部时间线', '#4cd98a'], [48, '组合蒙版', '星形与圆形重叠处抵消：在右侧「蒙版」里换合并方式看看', '#ff8ac2']];
  for (const [beat, name, note, color] of notes) push('add_marker', { timeMs: at(beat), name, note, color });
  push('set_cover', { timeMs: at(DEMO_COVER_BEAT) });
  return calls;
}
export function buildDemo(keys: Readonly<Record<string, string>>, sizes?: Readonly<Record<string, number>>, createdAtMs = 0): Draft {
  const r = executeCommands(createDraft({ id: DEMO_ID, name: DEMO_NAME, createdAtMs, ratio: '16:9' }), demoCalls(keys, sizes), catalog);
  if (!r.ok) throw new Error(`示例工程无法生成：${r.error.message} ${r.error.path ?? ''}`);
  return r.draft;
}
