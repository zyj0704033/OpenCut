import type { Clip, Draft, RawCall } from '@opencut/core';
import { clipBeats, timelineSpeech } from '@opencut/core';

/** 对比「写脚本」与「提交 JSON 命令」的任务。每个任务有准备好的草稿、用户会说的话和程序化的核对 */
export interface Task { id: string; title: string; prompt: string; setup(assetId: string): RawCall[]; check(before: Draft, after: Draft): string[] }

const SCRIPT: [string, boolean][] = [
  ['大家好欢迎来到今天的开箱', true], ['这款耳机的价格是三百九十九', true], ['先看看包装里有什么', true], ['对了我家楼下新开了面馆', false], ['耳机本体非常轻只有四克', true],
  ['同类产品的价格普遍要五百', true], ['降噪效果我觉得很不错', true], ['昨天下雨我没带伞淋湿了', false], ['续航官方说是八个小时', true], ['活动期间价格还能再降', true],
  ['音质方面低音比较足', true], ['戴着跑步也不会掉下来', true], ['我朋友最近在学做蛋糕', false], ['老款的价格已经跌了一半', true], ['充电盒支持无线充电', true],
  ['通话的时候风噪控制得好', true], ['上周末我去爬山腿很酸', false], ['如果看重价格就选老款', true], ['追求降噪就选这一款', true], ['以上就是全部内容再见', true],
];
const LINES = SCRIPT.map(([text, keep], i) => { const startMs = 700 + i * 3050 + (i % 3) * 170, step = 210; return { text, keep, startMs, endMs: startMs + text.length * step, words: [...text].map((t, k) => ({ text: t, startMs: startMs + k * step, endMs: startMs + (k + 1) * step })) }; });
const talk = (assetId: string): RawCall[] => [
  { name: 'set_asset_analysis', params: { assetId, analysis: { transcript: LINES.map(({ keep: _, ...l }) => l) } } },
  { name: 'add_clip', params: { assetId } },
  { name: 'add_clip', params: { assetId: 'music_sunny_ukulele', atMs: 0, durationMs: 60_000 } },
];
const CAPTIONS = Array.from({ length: 40 }, (_, i) => ({ startMs: i * 1900, endMs: i * 1900 + 1600, text: [`${i + 1}号套餐只要${(i + 3) * 10}元`, '这个颜色很好看', '续航和降噪都比上一代有明显提升', `到手价${(i + 2) * 50}元`][i % 4]! }));

const clips = (d: Draft): Clip[] => d.tracks.flatMap((t) => t.clips);
const texts = (d: Draft) => clips(d).filter((c) => c.type === 'text');
const main = (d: Draft) => d.tracks.find((t) => t.main)!.clips;
const near = (a: number, b: number, tolerance = 40) => Math.abs(a - b) <= tolerance;
const beatsOf = (d: Draft) => clips(d).flatMap((c) => (c.type === 'audio' ? clipBeats(d, c) : []));

export const tasks: Task[] = [
  {
    id: 'small', title: '一步小改', prompt: '把标题改成“新品发布”，颜色改成 #FFD400。',
    setup: (a) => [...talk(a), { name: 'add_text', params: { content: '旧标题', atMs: 0, durationMs: 3000 } }],
    check(before, after) {
      const t = texts(after), out: string[] = [];
      if (t.length !== 1 || t[0]!.text.content !== '新品发布') out.push('标题文字不对');
      if (t[0]?.text.style.color.toLowerCase() !== '#ffd400') out.push('颜色不对');
      if (JSON.stringify(main(before)) !== JSON.stringify(main(after))) out.push('改动了视频');
      return out;
    },
  },
  {
    id: 'beat-text', title: '按文稿和节拍加字', prompt: '每句提到“价格”的话，在离这句话开头最近的音乐拍点上加一个文字“重点”，字号 12，持续 1 秒。',
    setup: talk,
    check(before, after) {
      const beats = beatsOf(before), want = LINES.filter((l) => l.text.includes('价格')).map((l) => beats.reduce((a, b) => (Math.abs(b - l.startMs) < Math.abs(a - l.startMs) ? b : a))), got = texts(after).map((c) => c.startMs).sort((a, b) => a - b), out: string[] = [];
      if (got.length !== want.length || got.some((g, i) => !near(g, want[i]!))) out.push(`位置不对：应为 ${want.join(',')}，实际 ${got.join(',')}`);
      if (texts(after).some((c) => c.text.content !== '重点' || c.text.style.fontSize !== 12 || !near(c.durationMs, 1000))) out.push('内容、字号或时长不对');
      return out;
    },
  },
  {
    id: 'montage', title: '按节拍切分', prompt: '在音乐播放的范围内，把主轨视频从第一拍开始每 8 拍切一刀，切出来的片段隔一个放大到 1.15 倍（第 2、4、6……段放大，其余保持不变）。',
    setup: talk,
    check(before, after) {
      const beats = beatsOf(before), list = main(after), cuts = list.slice(1).map((c) => c.startMs), out: string[] = [];
      // 「从第一拍开始」可理解为第一拍就切，或从第一拍数满 8 拍再切。音乐结束处可以多切一刀，避免放大延续到没有音乐的部分
      const all = beats.filter((_, i) => i % 8 === 0), end = Math.max(...clips(before).filter((c) => c.type === 'audio').map((c) => c.startMs + c.durationMs)), options = [all, all.slice(1)].flatMap((o) => [o, [...o, end]]);
      if (!options.some((o) => o.length === cuts.length && o.every((b, i) => near(b, cuts[i]!)))) out.push(`切点不对：应有 ${all.length} 或 ${all.length - 1} 刀，实际 ${cuts.length} 刀`);
      if (list.some((c, i) => 'transform' in c && !near(c.transform.scale * 1000, i % 2 ? 1150 : 1000, 2))) out.push('缩放不对');
      return out;
    },
  },
  {
    id: 'judge', title: '判断内容再剪', prompt: '这是一段耳机开箱口播。删掉和耳机无关的跑题内容，然后给剩下的每句话加上字幕。',
    setup: talk,
    check(_, after) {
      const left = timelineSpeech(after).lines.filter((l) => l.text.length > 3).map((l) => l.text), out: string[] = [], caps = texts(after), speech = timelineSpeech(after).lines;
      const gone = LINES.filter((l) => !l.keep && left.includes(l.text)), lost = LINES.filter((l) => l.keep && !left.includes(l.text));
      if (gone.length) out.push(`没删：${gone.map((l) => l.text).join('、')}`);
      if (lost.length) out.push(`误删或剪坏：${lost.map((l) => l.text).join('、')}`);
      const missing = speech.filter((l) => !caps.some((c) => near(c.startMs, l.startMs, 200) && c.text.content.replace(/\W/gu, '').slice(0, 3) === l.text.replace(/\W/gu, '').slice(0, 3)));
      if (missing.length) out.push(`${missing.length} 句字幕缺失或没对准`);
      return out;
    },
  },
  {
    id: 'captions', title: '批量改字幕', prompt: '字幕统一改一下：里面的“元”都换成“块钱”；换完之后超过 10 个字的字号改成 5，其余改成 7；数字开头的改成橙色 #FF8800，其他颜色不动。',
    setup: (a) => [...talk(a), { name: 'add_captions', params: { captions: CAPTIONS } }],
    check(before, after) {
      const old = texts(before), bad = texts(after).filter((c, i) => { const want = CAPTIONS[i]!.text.replaceAll('元', '块钱'); return c.text.content !== want || c.text.style.fontSize !== ([...want].length > 10 ? 5 : 7) || c.text.style.color.toLowerCase() !== (/^\d/.test(want) ? '#ff8800' : old[i]!.text.style.color.toLowerCase()); });
      return [...(texts(after).length !== 40 ? ['字幕条数变了'] : []), ...(bad.length ? [`${bad.length} 条不对，如「${bad[0]!.text.content}」字号 ${bad[0]!.text.style.fontSize} 颜色 ${bad[0]!.text.style.color}`] : [])];
    },
  },
  {
    id: 'chain', title: '连锁修改', prompt: '先把相邻两句话之间超过 0.6 秒的空隙剪短到 0.3 秒，不超过的不动；然后给每句话加字幕，提到“价格”的那几条字幕用黄色 #FFD400，其他用白色 #FFFFFF。',
    setup: talk,
    check(_, after) {
      const speech = timelineSpeech(after).lines, caps = texts(after).sort((a, b) => a.startMs - b.startMs), out: string[] = [];
      if (speech.length !== LINES.length || speech.some((l, i) => l.text !== LINES[i]!.text)) return ['说话内容被剪坏了'];
      const gaps = speech.slice(1).filter((l, i) => { const old = LINES[i + 1]!.startMs - LINES[i]!.endMs; return !near(l.startMs - speech[i]!.endMs, old > 600 ? 300 : old, 70); });
      if (gaps.length) out.push(`${gaps.length} 处空隙不对`);
      if (caps.length !== speech.length || caps.some((c, i) => !near(c.startMs, speech[i]!.startMs, 100))) out.push('字幕数量或时间不对');
      else if (caps.some((c, i) => c.text.style.color.toLowerCase() !== (speech[i]!.text.includes('价格') ? '#ffd400' : '#ffffff'))) out.push('字幕颜色不对');
      return out;
    },
  },
  {
    id: 'split', title: '按比例拆分', prompt: '超过 8 个字的字幕，每条从中间拆成前后两条（字数为单数时前一条多一个字），时间按字数比例分，首尾相接；8 个字及以下的不动。',
    setup: (a) => [...talk(a), { name: 'add_captions', params: { captions: CAPTIONS } }],
    check(_, after) {
      const want = CAPTIONS.flatMap((c) => { const t = [...c.text]; if (t.length <= 8) return [c]; const k = Math.ceil(t.length / 2), mid = c.startMs + ((c.endMs - c.startMs) * k) / t.length; return [{ startMs: c.startMs, endMs: mid, text: t.slice(0, k).join('') }, { startMs: mid, endMs: c.endMs, text: t.slice(k).join('') }]; });
      const got = texts(after).sort((a, b) => a.startMs - b.startMs);
      if (got.length !== want.length) return [`应有 ${want.length} 条，实际 ${got.length} 条`];
      const bad = got.filter((c, i) => c.text.content !== want[i]!.text || !near(c.startMs, want[i]!.startMs, 50) || !near(c.startMs + c.durationMs, want[i]!.endMs, 50));
      return bad.length ? [`${bad.length} 条文字或时间不对，如「${bad[0]!.text.content}」${bad[0]!.startMs}`] : [];
    },
  },
];
