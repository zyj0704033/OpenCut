import { z } from 'zod';
import { RATIO_VALUES } from '@opencut/core';
import { aiSettings } from '../settings.ts';
import type { Asset } from '@opencut/core';
import { VOICES } from '../models/registry.ts';
import { autoCaptions, matchScript } from './captions.ts';
import { Notice, type FeatureContext, type FeatureResult } from './common.ts';
import { markBeats, syncToBeats, analyzeBeats } from './music.ts';
import { autoColor, autoReframe } from './picture.ts';
import { detectCuts, splitScenes } from './scenes.ts';
import { cleanSpeech, enhanceVoice, removeSilence } from './speech.ts';
import { transcribeAsset, transcriptCall } from './transcript.ts';
import { applyTemplate, templateList } from './template.ts';
import { voiceover } from './voiceover.ts';
import { stabilizeVideo, trackObject } from './motion.ts';
import { duckMusic } from './sound-bed.ts';
import { autoPackage, beatMontage, extractHighlights, talkingHead } from './workflows.ts';
import { STYLES, STYLE_IDS } from '../lib/styles.ts';
import { call } from '@opencut/core';

/** 智能工具：一处定义，工具面板、右键菜单和 AI 助手共用 */
export interface SmartTool<S extends z.ZodType = z.ZodType> { name: string; title: string; description: string; params: S; /** 多步的一键流程，在助手面板里给出可预览的方案 */ workflow?: boolean; run(ctx: FeatureContext, params: z.output<S>): Promise<FeatureResult> }
const define = <S extends z.ZodType>(t: SmartTool<S>): SmartTool => t as unknown as SmartTool;

const clipIds = z.array(z.string()).min(1).optional().describe('缺省为整条时间线');
const language = z.string().nullable().default(null).describe('zh、en 等；null 自动判断');
const asr = () => aiSettings.getState().asrModel;
const style = z.enum(STYLE_IDS).describe(`风格：${STYLES.map((s) => `${s.id} ${s.name}（${s.description}）`).join('；')}`);
const ratios = Object.keys(RATIO_VALUES) as [string, ...string[]];

export const smartTools: SmartTool[] = [
  define({
    name: 'auto_captions', title: '识别字幕', description: '在本机识别说话内容，生成带逐词时间的字幕。highlight 为逐词高亮样式。',
    params: z.object({ clipIds, language, replace: z.boolean().default(true).describe('替换已有字幕，沿用其样式'), highlight: z.enum(['none', 'color', 'fill', 'pop', 'box']).default('none') }),
    run: (ctx, p) => autoCaptions(ctx, { ...p, model: asr(), highlight: p.highlight === 'none' ? null : { mode: p.highlight, color: '#ffd400', boxColor: '#ff3b5c' } }),
  }),
  define({
    name: 'match_script', title: '文稿匹配', description: '已有准确文稿时，把它按声音对齐为字幕。每行一条，过长自动断开。',
    params: z.object({ script: z.string().min(1), clipIds, language, replace: z.boolean().default(true) }), run: (ctx, p) => matchScript(ctx, { ...p, model: asr() }),
  }),
  define({
    name: 'analyze_assets', title: '分析素材', description: '理解素材内容并写入分析结果：transcript 逐字稿、shots 镜头切换、beats 节拍。不改变剪辑。返回分析文本。素材没有逐字稿而你需要知道说了什么时使用。',
    params: z.object({ assetIds: z.array(z.string()).min(1), kinds: z.array(z.enum(['transcript', 'shots', 'beats'])).min(1), language }), run: analyzeAssets,
  }),
  define({
    name: 'remove_silence', title: '智能去静音', description: '剪掉静音段并让后面的内容左移。',
    params: z.object({ clipIds, minSilenceMs: z.number().int().min(150).max(10000).default(500).describe('短于它的停顿保留'), paddingMs: z.number().int().min(0).max(1000).default(120).describe('静音两侧保留的余量') }), run: removeSilence,
  }),
  define({
    name: 'clean_speech', title: '清理口误', description: '按逐词文稿剪掉语气词（嗯、呃、um）、重说的内容和长停顿。',
    params: z.object({ clipIds, include: z.array(z.enum(['filler', 'repeat', 'pause'])).min(1).default(['filler', 'repeat', 'pause']), language }), run: (ctx, p) => cleanSpeech(ctx, { ...p, model: asr() }),
  }),
  define({
    name: 'split_scenes', title: '镜头分割', description: '检测画面切换，在切换处分割视频片段。', params: z.object({ clipIds, sensitivity: z.number().min(0).max(1).default(0.5).describe('越大越容易判为切换') }), run: splitScenes,
  }),
  define({
    name: 'mark_beats', title: '标记节拍', description: '检测音乐节拍并标记，返回 BPM 与节拍时刻（时间线毫秒）。', params: z.object({ clipIds, density: z.enum(['bar', 'half', 'beat', 'double']).default('beat').describe('每小节、每两拍、每拍、每半拍') }), run: markBeats,
  }),
  define({
    name: 'sync_to_beats', title: '音乐卡点', description: '把主轨片段依次裁到音乐节拍上，使切换点踩在拍点。', params: z.object({ audioClipId: z.string().optional().describe('缺省取最长的音频'), density: z.enum(['bar', 'half', 'beat', 'double']).default('half') }), run: syncToBeats,
  }),
  define({
    name: 'auto_color', title: '智能调色', description: '按画面实际亮度、对比、偏色和饱和度自动校正。', params: z.object({ clipIds, strength: z.number().min(0).max(1).default(0.75) }), run: autoColor,
  }),
  define({
    name: 'auto_reframe', title: '智能转比例', description: '改变画布比例，并让每个片段铺满画面、跟随人物或主体构图。', params: z.object({ ratio: z.enum(ratios), clipIds: clipIds.describe('缺省为主轨全部片段') }), run: autoReframe,
  }),
  define({
    name: 'text_to_speech', title: '文本朗读', description: `合成中英文语音放到音频轨。给 clipIds 朗读这些文字片段并对齐其位置；或给 text 与 atMs。音色：${VOICES.map((v) => `${v.id} ${v.name}`).join('、')}`,
    params: z.object({ clipIds: z.array(z.string()).min(1).optional(), text: z.string().optional(), atMs: z.number().int().min(0).default(0), voice: z.string().optional().describe('缺省用用户选择的音色'), speed: z.number().min(0.6).max(1.6).default(1) }),
    run: (ctx, p) => voiceover(ctx, { ...p, voice: p.voice ?? aiSettings.getState().voice }),
  }),
  define({
    name: 'apply_template', title: '套用成片模板', description: `按模板一次生成整条片子：卡点剪切、转场、字幕标题、贴纸、滤镜和配乐，接在主轨末尾，之后仍可逐处修改。适合用户只给了素材、想快速出片。可选：${templateList}`,
    params: z.object({ templateId: z.string(), assetIds: z.array(z.string()).optional().describe('依次放入各镜头的视频或图片素材；缺省按导入顺序取用全部，不够时循环使用') }), run: applyTemplate,
  }),
  define({
    name: 'enhance_voice', title: '优化人声', description: '为有声音的片段降噪并统一响度。', params: z.object({ clipIds, denoise: z.boolean().default(true), normalize: z.boolean().default(true) }), run: enhanceVoice,
  }),
  define({
    name: 'duck_music', title: '人声闪避', description: '有人说话时自动压低配乐、停顿时恢复。加了配乐又有人声时使用。', params: z.object({ clipIds: clipIds.describe('要压低的配乐，缺省自动找'), level: z.number().min(0).max(1).default(0.14).describe('说话时的音量') }), run: duckMusic,
  }),
  define({
    name: 'stabilize_video', title: '视频防抖', description: '分析镜头晃动并开启防抖。已分析过的片段只改强度，不会重算。', params: z.object({ clipIds, strength: z.number().min(0).max(1).default(0.5).describe('越大越稳，画面裁切也越多') }), run: stabilizeVideo,
  }),
  define({
    name: 'track_object', title: '跟踪目标', description: '跟踪视频里的一个目标，得到可供 set_follow 使用的 motionId。target 自动寻找人物、人脸或主体；画面里有多个或要跟踪特定物体时，先用 view_frames 看清位置再给 box。follow 让文字、贴纸、画中画跟着它走；hide 给它打码（人脸、车牌等）。',
    params: z.object({
      atMs: z.number().int().min(0).describe('时间线上能看清目标的时刻'), clipId: z.string().optional().describe('缺省为该时刻最下层的视频'), name: z.string().min(1).max(40).describe('目标名称，如「红衣女孩」'),
      target: z.enum(['person', 'face', 'subject']).optional().describe('自动寻找的对象，缺省 person'),
      box: z.object({ x: z.number().min(-0.5).max(0.5), y: z.number().min(-0.5).max(0.5), width: z.number().min(0.01).max(1), height: z.number().min(0.01).max(1) }).optional().describe('画布坐标：中心 x/y（边缘 ±0.5），宽高占画布的比例'),
      follow: z.object({ clipIds: z.array(z.string()).min(1), place: z.enum(['keep', 'center']).default('keep'), offset: z.object({ x: z.number(), y: z.number() }).optional() }).optional(),
      hide: z.enum(['none', 'mosaic', 'blur']).default('none'),
    }), run: trackObject,
  }),
  define({
    name: 'talking_head', title: '口播精剪', workflow: true, description: '一键处理口播、讲解、访谈：剪掉口误、重复和停顿，优化人声，跳切处推近，生成字幕，加轻音乐并在说话时压低。',
    params: z.object({ clean: z.boolean().default(true).describe('false 时只剪停顿'), captions: z.boolean().default(true), zoom: z.boolean().default(true), voice: z.boolean().default(true), music: z.boolean().default(false), style: style.default('business') }), run: (ctx, p) => talkingHead(ctx, { ...p, model: asr() }),
  }),
  define({
    name: 'beat_montage', title: '卡点混剪', workflow: true, description: '一键把一组视频和图片剪成踩着节拍的混剪：自动挑出清晰好看的部分，配音乐、转场、滤镜和标题。会用新的剪辑替换主轨内容。时间线为空时用全部素材。',
    params: z.object({ assetIds: z.array(z.string()).min(1).optional().describe('缺省用主轨上的片段，主轨为空则用全部素材'), style: style.default('energetic'), musicId: z.string().optional().describe('内置配乐 ID，缺省由风格决定；时间线上已有带节拍的音乐时沿用'), targetMs: z.number().int().min(3000).max(90_000).optional().describe('成片时长，缺省按素材多少决定'), title: z.string().max(40).optional(), ratio: z.enum(ratios).optional() }), run: beatMontage,
  }),
  define({
    name: 'extract_highlights', title: '长视频提取精华', workflow: true, description: '一键把长视频剪短：按说话内容、声音起伏和画面变化打分，留下最精彩的几段。需要按具体主题挑选时，应自己读 get_transcript 再用 delete_ranges。',
    params: z.object({ clipIds, targetMs: z.number().int().min(5000).max(600_000).default(60_000), useTranscript: z.boolean().default(true).describe('识别说话内容来判断重点；false 只看声音和画面，更快'), captions: z.boolean().default(false) }), run: (ctx, p) => extractHighlights(ctx, { ...p, model: asr() }),
  }),
  define({
    name: 'auto_package', title: '自动包装', workflow: true, description: '一键给剪好的片子加上片头标题、统一滤镜、转场、配乐和片尾，风格协调，不改动原有剪辑。',
    params: z.object({ title: z.string().max(40).optional().describe('片名，缺省取草稿名或开头的话'), style: style.default('fresh'), music: z.boolean().default(true), musicId: z.string().optional(), transitions: z.boolean().default(true), filter: z.boolean().default(true), ending: z.boolean().default(true) }), run: autoPackage,
  }),
];
export const getSmartTool = (name: string): SmartTool | undefined => smartTools.find((t) => t.name === name);

async function analyzeAssets(ctx: FeatureContext, p: { assetIds: string[]; kinds: ('transcript' | 'shots' | 'beats')[]; language: string | null }): Promise<FeatureResult> {
  const calls: FeatureResult['calls'] = [], lines: string[] = [], steps = p.assetIds.length * p.kinds.length;
  let step = 0;
  for (const id of p.assetIds) {
    const asset: Asset | undefined = ctx.draft.assets[id];
    if (!asset) throw new Notice(`素材 ${id} 不存在，现有：${Object.keys(ctx.draft.assets).join(', ')}`);
    for (const kind of p.kinds) {
      const from = step / steps, to = ++step / steps, whole = { startMs: 0, endMs: asset.durationMs };
      if (kind === 'transcript' && (asset.hasAudio || asset.type === 'audio')) {
        const t = await transcribeAsset(asset, [whole], ctx.job, { model: asr(), language: p.language, from, to });
        if (t.segments.length) calls.push(transcriptCall(asset, t));
        lines.push(`${id} 逐字稿（素材毫秒）：`, ...(t.segments.length ? t.segments.map((s) => `  ${s.startMs}-${s.endMs} ${s.text}`) : ['  没有说话内容']));
      } else if (kind === 'shots' && asset.type === 'video') {
        const cuts = await detectCuts(asset, whole, ctx.job, 0.5, (r) => ctx.job.update(`分析镜头「${asset.name}」`, from + (to - from) * r)), edges = [0, ...cuts, asset.durationMs];
        const shots = edges.slice(1).map((e, i) => ({ startMs: edges[i]!, endMs: e }));
        calls.push(call('set_asset_analysis', { assetId: id, analysis: { shots } }));
        lines.push(`${id} 共 ${shots.length} 个镜头（素材毫秒）：${shots.map((s) => `${s.startMs}-${s.endMs}`).join(' ')}`);
      } else if (kind === 'beats' && (asset.hasAudio || asset.type === 'audio')) {
        const r = await analyzeBeats(ctx, { assetId: id });
        if (r.beatsMs.length) calls.push(call('set_asset_analysis', { assetId: id, analysis: { beatsMs: r.beatsMs, bpm: r.bpm } }));
        lines.push(r.beatsMs.length ? `${id} ${r.bpm} BPM，节拍（素材毫秒）：${r.beatsMs.slice(0, 200).join(' ')}` : `${id} 没有明显节拍`);
      } else lines.push(`${id} 不支持 ${kind} 分析`);
    }
  }
  return { calls, summary: `已分析 ${p.assetIds.length} 个素材`, label: '分析素材', data: lines.join('\n') };
}
