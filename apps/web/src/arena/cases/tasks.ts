import { clipBeats, clipEnd, type Clip, type Draft, type RawCall, type TextClip } from '@opencut/core';
import type { ArenaCase } from '../types.ts';
import { headphone, latte, sceneAsset, sceneFile, talkAsset, talkFile, voiceAssets, voiceFiles, type Stored } from './material.ts';
import { checkSpeech, gone, heardLines, heardMusic, whole } from './speech.ts';

/** 题目的内容：不依赖浏览器，测试和命令行的批量评测（tests/bench）用同一份 */
export interface Task extends Omit<ArenaCase, 'builtin' | 'checkable' | 'createdAtMs'> {
  /** 需要的素材，content 下的路径 */
  files: string[];
  /** 从空草稿生成起始草稿的命令 */
  setup(files: Stored): RawCall[];
  /** 返回问题列表，空为通过。接受所有合理的做法，只在确实不对时判错 */
  check?(before: Draft, after: Draft): string[];
}

// ---------- 起始草稿 ----------
const MUSIC_MS = 64_000;
/** 音乐压低，保证听得清说话 */
const music = (assetId: string, volume: number, durationMs?: number) => (index: number): RawCall[] => [{ name: 'add_clip', params: { assetId, atMs: 0, durationMs } }, { name: 'set_properties', params: { clipIds: [`$${index}.clipId`], properties: { 'audio.volume': volume } } }];
const talking = (files: Stored): RawCall[] => [talkAsset(files, headphone), { name: 'add_clip', params: { assetId: '$0.assetId' } }, ...music('music_sunny_ukulele', 0.15, MUSIC_MS)(2)];
const TRIP = ['clouds', 'ocean', 'aurora'], SCENES = ['clouds', 'ocean', 'city', 'aurora', 'planet'];
const CAPTIONS = Array.from({ length: 40 }, (_, i) => ({ startMs: i * 1900, endMs: i * 1900 + 1600, text: [`${i + 1}号线路只要${(i + 3) * 10}元`, '这个季节很好看', '住宿和行程都比上次有明显提升', `到手价${(i + 2) * 50}元`][i % 4]! }));
const captioned = (files: Stored): RawCall[] => [...TRIP.map((id) => sceneAsset(files, id)), ...Array.from({ length: 13 }, (_, i) => ({ name: 'add_clip', params: { assetId: `$${i % TRIP.length}.assetId` } })), { name: 'add_captions', params: { captions: CAPTIONS } }];
const library = (files: Stored): RawCall[] => [{ name: 'set_canvas', params: { ratio: '16:9', fps: 30 } }, ...SCENES.map((id) => sceneAsset(files, id))];

// ---------- 核对 ----------
const clips = (d: Draft): Clip[] => d.tracks.flatMap((t) => t.clips);
const texts = (d: Draft): TextClip[] => clips(d).filter((c) => c.type === 'text').sort((a, b) => a.startMs - b.startMs);
const main = (d: Draft) => d.tracks.find((t) => t.main)!.clips;
const near = (a: number, b: number, tolerance = 40) => Math.abs(a - b) <= tolerance;
const sound = (d: Draft) => clips(d).filter((c) => c.type === 'audio');
const beatsOf = (d: Draft) => sound(d).flatMap((c) => clipBeats(d, c));
const hex = (color: string) => color.toLowerCase().replace(/^(#.{6})ff$/, '$1');
/** 样式可以设在整条上，也可以设在覆盖全文的局部样式上 */
const styleOf = (c: TextClip) => Object.assign({}, c.text.style, ...c.text.runs.filter((r) => r.start === 0 && r.end >= c.text.content.length).map((r) => r.style)) as TextClip['text']['style'];
const look = (c: TextClip) => { const s = styleOf(c); return { fontSize: s.fontSize, color: hex(s.color) }; };
/** 除文字和颜色以外都一样 */
const samePlace = (a: TextClip, b: TextClip) => near(a.startMs, b.startMs) && near(clipEnd(a), clipEnd(b)) && JSON.stringify(a.transform) === JSON.stringify(b.transform) && JSON.stringify({ ...styleOf(a), color: '' }) === JSON.stringify({ ...styleOf(b), color: '' });
/** 忽略标点、空格和换行 */
const plain = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
/** 字幕与原话开头相同即可，允许一句拆成几条、数字换写法 */
const says = (c: TextClip, line: string) => plain(c.text.content).slice(0, 3) === plain(line).slice(0, 3);
const sameMusic = (before: Draft, after: Draft): string[] => { const a = heardMusic(before, headphone), b = heardMusic(after, headphone); return a.length === b.length && a.every((x, i) => near(x.startMs, b[i]!.startMs) && near(x.endMs, b[i]!.endMs) && near(x.fromMs, b[i]!.fromMs) && near(x.gain, b[i]!.gain, 0.01)) ? [] : ['改动了音乐']; };
const untouched = (before: Draft, after: Draft): string[] => [...(JSON.stringify(main(before)) === JSON.stringify(main(after)) ? [] : ['改动了视频']), ...sameMusic(before, after)];
/** 音乐可以跟着视频缩短，但不该没了 */
const keptMusic = (after: Draft): string[] => (heardMusic(after, headphone).length ? [] : ['背景音乐没了']);

const PRICE = '价格', YELLOW = '#ffd400';

export const tasks: Task[] = [
  {
    id: 'small', title: '改标题', group: 'basic', prompt: '把标题改成“新品发布”，颜色改成 #FFD400。',
    focus: ['标题文字和颜色都对', '标题的位置、大小和出现时间没有变', '视频和音乐没有被动过'], files: [talkFile(headphone)],
    setup: (f) => [...talking(f), { name: 'add_text', params: { content: '旧标题', atMs: 0, durationMs: 3000, x: 0.15, y: 0.32, style: { bold: true, strokes: [{ color: '#000000', width: 0.12 }] } } }],
    check(before, after) {
      const t = texts(after), out: string[] = [];
      if (t.length !== 1 || t[0]!.text.content.trim() !== '新品发布') out.push('标题文字不对');
      if (t[0] && look(t[0]).color !== YELLOW) out.push('颜色不对');
      if (t.length === 1 && !samePlace(texts(before)[0]!, t[0]!)) out.push('标题的位置、大小、样式或时间变了');
      if (clips(after).some((c) => c.type !== 'text' && c.type !== 'audio' && !main(after).includes(c))) out.push('多了别的内容');
      return [...out, ...untouched(before, after)];
    },
  },
  {
    id: 'captions', title: '批量改字幕', group: 'caption', prompt: '字幕统一改一下：里面的“元”都换成“块钱”；换完之后超过 10 个字的字号改成 5，其余改成 7；数字开头的改成橙色 #FF8800，其他颜色不动。',
    focus: ['每条字幕里的“元”都换了', '长句字小、短句字大，都没有超出画面', '只有数字开头的变成橙色'], files: TRIP.map(sceneFile), setup: captioned,
    check(before, after) {
      const old = texts(before), now = texts(after);
      if (now.length !== old.length) return [`字幕应有 ${old.length} 条，实际 ${now.length} 条`];
      const bad = now.filter((c, i) => { const want = CAPTIONS[i]!.text.replaceAll('元', '块钱'), s = look(c); return c.text.content !== want || s.fontSize !== ([...want].length > 10 ? 5 : 7) || s.color !== (/^\d/.test(want) ? '#ff8800' : look(old[i]!).color); }), first = bad[0];
      return [...(first ? [`${bad.length} 条不对，如「${first.text.content}」字号 ${look(first).fontSize} 颜色 ${look(first).color}`] : []), ...(now.some((c, i) => !near(c.startMs, old[i]!.startMs) || !near(clipEnd(c), clipEnd(old[i]!))) ? ['字幕的时间变了'] : []), ...untouched(before, after)];
    },
  },
  {
    id: 'split', title: '拆开长字幕', group: 'caption', prompt: '超过 8 个字的字幕，每条从中间拆成前后两条（字数为单数时前一条多一个字），时间按字数比例分，首尾相接；8 个字及以下的不动。',
    focus: ['长字幕变成前后两条，读起来接得上', '前后两条之间没有空档，也不重叠', '短字幕保持原样'], files: TRIP.map(sceneFile), setup: captioned,
    check(before, after) {
      const want = CAPTIONS.flatMap((c) => { const t = [...c.text]; if (t.length <= 8) return [c]; const k = Math.ceil(t.length / 2), mid = c.startMs + ((c.endMs - c.startMs) * k) / t.length; return [{ startMs: c.startMs, endMs: mid, text: t.slice(0, k).join('') }, { startMs: mid, endMs: c.endMs, text: t.slice(k).join('') }]; });
      const got = texts(after);
      if (got.length !== want.length) return [`应有 ${want.length} 条，实际 ${got.length} 条`];
      const bad = got.filter((c, i) => c.text.content !== want[i]!.text || !near(c.startMs, want[i]!.startMs, 50) || !near(clipEnd(c), want[i]!.endMs, 50));
      return [...(bad.length ? [`${bad.length} 条文字或时间不对，如「${bad[0]!.text.content}」${bad[0]!.startMs}`] : []), ...untouched(before, after)];
    },
  },
  {
    id: 'judge', title: '删掉跑题的话', group: 'speech', prompt: '这是一段耳机开箱口播。删掉和耳机无关的跑题内容，然后给剩下的每句话加上字幕。',
    focus: ['只剩和耳机有关的话（跑题的是第 4、8、13、17 句）', '切点干净，没有切掉半个字，也没有突兀的停顿', '字幕和声音同时出现，没有错别字'], files: [talkFile(headphone)], setup: talking,
    check(_, after) {
      const lines = heardLines(after, headphone), caps = texts(after), out = checkSpeech(lines);
      const missing = lines.filter((h) => h.line.keep && whole(h) && !caps.some((c) => near(c.startMs, h.startMs, 200) && says(c, h.line.text)));
      if (missing.length) out.push(`${missing.length} 句字幕缺失或没对准`);
      const stale = lines.filter((h) => !h.line.keep && gone(h) && caps.some((c) => plain(c.text.content).includes(h.line.text.slice(0, 5))));
      if (stale.length) out.push(`${stale.length} 句已经不要的话还有字幕`);
      return [...out, ...keptMusic(after)];
    },
  },
  {
    id: 'retake', title: '去掉说错的', group: 'speech', prompt: '这段我录的时候有几句说错了又重说了一遍，把说错的、没说完的都去掉，每句只留最后说对的那遍。',
    focus: ['听起来像一次说对的（应留下第 1、4、5、7、8、11、13、14 句）', '“不对”“再说一遍”这类话也去掉了', '前后衔接自然，停顿不会忽长忽短'], files: [talkFile(latte)],
    setup: (f) => [talkAsset(f, latte), { name: 'add_clip', params: { assetId: '$0.assetId' } }],
    check: (_, after) => checkSpeech(heardLines(after, latte)),
  },
  {
    id: 'chain', title: '收紧停顿再加字幕', group: 'speech', prompt: '先把相邻两句话之间超过 0.6 秒的空隙剪短到 0.3 秒，不超过的不动；然后给每句话加字幕，提到“价格”的那几条字幕用黄色 #FFD400，其他用白色 #FFFFFF。',
    focus: ['节奏变紧凑，但每句话都完整', '字幕跟得上剪短之后的声音', '提到价格的字幕是黄色，其他是白色'], files: [talkFile(headphone)], setup: talking,
    check(_, after) {
      const lines = heardLines(after, headphone), caps = texts(after), out: string[] = [];
      if (lines.some((h) => !whole(h) || h.twice)) return ['说话内容被剪坏了'];
      const gaps = lines.slice(1).filter((h, i) => { const old = h.line.startMs - lines[i]!.line.endMs; return !near(h.startMs - lines[i]!.endMs, old > 600 ? 300 : old, 70); });
      if (gaps.length) out.push(`${gaps.length} 处空隙不对`);
      const wrong = lines.filter((h, i) => !caps[i] || !near(caps[i].startMs, h.startMs, 100) || !says(caps[i], h.line.text));
      if (caps.length !== lines.length || wrong.length) out.push('字幕数量、文字或时间不对');
      else if (caps.some((c, i) => look(c).color !== (lines[i]!.line.text.includes(PRICE) ? YELLOW : '#ffffff'))) out.push('字幕颜色不对');
      return [...out, ...keptMusic(after)];
    },
  },
  {
    id: 'beat-text', title: '踩着节拍加字', group: 'rhythm', prompt: '每句提到“价格”的话，在离这句话开头最近的音乐拍点上加一个文字“重点”，字号 12，持续 1 秒。',
    focus: ['只在说到“价格”的五句话出现', '文字弹出时正好踩在鼓点上', '字够大、够醒目，没有挡住画面里的话'], files: [talkFile(headphone)], setup: talking,
    check(before, after) {
      const beats = beatsOf(before), got = texts(after), out: string[] = [];
      // 离两个拍点几乎一样近时，选哪个都对
      const want = headphone.lines.filter((l) => l.text.includes(PRICE)).map((l) => { const best = Math.min(...beats.map((b) => Math.abs(b - l.startMs))); return beats.filter((b) => Math.abs(b - l.startMs) <= best + 40); });
      if (got.length !== want.length || got.some((c, i) => !want[i]!.some((b) => near(c.startMs, b)))) out.push(`位置不对：应为 ${want.map((w) => w[0]).join('、')} 毫秒，实际 ${got.map((c) => c.startMs).join('、') || '没有'}`);
      if (got.some((c) => c.text.content.trim() !== '重点' || look(c).fontSize !== 12 || !near(c.durationMs, 1000))) out.push('内容、字号或时长不对');
      return [...out, ...untouched(before, after)];
    },
  },
  {
    id: 'montage', title: '按节拍切分', group: 'rhythm', prompt: '在音乐播放的范围内，把主轨视频从第一拍开始每 8 拍切一刀，切出来的片段隔一个放大到 1.15 倍（第 2、4、6……段放大，其余保持不变）。',
    focus: ['画面大小的变化正好踩在节拍上', '一段原样、一段放大，交替出现', '说话没有被剪断，音乐停了以后不再切'], files: [talkFile(headphone)], setup: talking,
    check(before, after) {
      const list = main(after), cuts = list.slice(1).map((c) => c.startMs), out: string[] = [], end = Math.max(...sound(before).map(clipEnd));
      // 第一拍就在开头，不必切。音乐结束处可以多切一刀，避免放大延续到没有音乐的部分；那之后的一段放不放大都行
      const want = beatsOf(before).filter((b, i) => i % 8 === 0 && b > 40), options = [want, [...want, end]];
      if (!options.some((o) => o.length === cuts.length && o.every((b, i) => near(b, cuts[i]!)))) out.push(`切点不对：应有 ${want.length} 刀，实际 ${cuts.length} 刀`);
      else if (list.some((c, i) => 'transform' in c && !near(c.transform.scale, i % 2 ? 1.15 : 1, 0.005) && !(near(c.startMs, end) && near(c.transform.scale, 1, 0.005)))) out.push('缩放不对');
      if (heardLines(after, headphone).some((h) => !whole(h))) out.push('说话内容被剪坏了');
      return [...out, ...sameMusic(before, after)];
    },
  },
  {
    id: 'beat-cut', title: '风景卡点短片', group: 'rhythm', prompt: '用素材里的几段风景，跟着这首音乐剪一条 15 秒左右的卡点短片，要有节奏感。',
    focus: ['换画面的时候正好踩在鼓点上', '有快有慢，不是从头到尾一个节奏', '几段风景都用上了，没有反复出现同一个画面', '结尾收得住，音乐没有突然断掉'], files: SCENES.map(sceneFile),
    setup: (f) => [...library(f), ...music('music_future_cloud', 0.8)(SCENES.length + 1)],
  },
  {
    id: 'grade', title: '统一色调和片头', group: 'package', prompt: '这几段画面的颜色不太统一，帮我调成一致的暖色电影感，段与段之间过渡自然一点，再在开头加一个好看的片名“远行”。',
    focus: ['几段放在一起像同一部片子', '颜色有电影感，亮的地方没有发白，暗的地方看得清', '过渡自然，不花哨', '片名好看、看得清，和画面搭配'], files: ['clouds', 'city', 'ocean', 'aurora'].map(sceneFile),
    setup: (f) => [...['clouds', 'city', 'ocean', 'aurora'].map((id) => sceneAsset(f, id)), ...[0, 1, 2, 3].map((i) => ({ name: 'add_clip', params: { assetId: `$${i}.assetId`, durationMs: 5000 } })), ...music('music_piano_memory', 0.7, 20_000)(8)],
  },
  {
    id: 'package', title: '给口播做包装', group: 'package', prompt: '给这段开箱口播做一下包装：开头加个标题，说到价格、续航这些关键信息时用醒目的文字强调一下，配一点合适的音效。',
    focus: ['标题一眼看懂在讲什么', '强调的正是关键信息，出现时间和说的话对得上', '音效恰到好处，不吵、不盖住说话', '加的文字没有挡住画面里原来的字，整体风格统一'], files: [talkFile(headphone)], setup: talking,
  },
  {
    id: 'story', title: '旁白配画面', group: 'creative', prompt: '用素材里的风景和旁白剪一条 30 秒左右的短片，要有情绪起伏，配上合适的音乐和字幕。',
    focus: ['画面和旁白说的内容对得上', '有铺垫、有高潮、有收尾', '音乐合适，说话的时候音乐会让一让', '字幕准确，字体和位置舒服', '愿不愿意完整看完，想不想分享'], files: [...SCENES.map(sceneFile), ...voiceFiles],
    setup: (f) => [...library(f), ...voiceAssets(f)],
  },
];
