import { isCjk, normalizeText, type TimedWord } from './words.ts';

export type MarkKind = 'filler' | 'repeat' | 'pause';
/** 文稿剪辑中的一个单元：一个词或一段停顿。时间为素材毫秒 */
export interface SpeechToken { kind: 'word' | 'pause'; text: string; startMs: number; endMs: number; /** 建议删除的原因 */ mark: MarkKind | null }

const FILLERS_ZH = ['嗯', '呃', '额', '啊', '哦', '唔', '哎', '诶', '欸', '那个', '这个', '就是说', '然后呢', '怎么说呢'];
/** 只有单独成句或前后有停顿时才算口头禅的词，避免误删「那个人」「这个问题」 */
const NEED_PAUSE = new Set(['啊', '哦', '哎', '那个', '这个', '就是说', '然后呢', '怎么说呢']);
const FILLERS_EN = ['um', 'uh', 'umm', 'uhh', 'uhm', 'erm', 'er', 'hmm', 'mm', 'mhm', 'ah'];

/** 由逐词文稿生成可编辑的单元，并标出语气词、重复和长停顿 */
export function analyzeSpeech(words: readonly TimedWord[], range: { startMs: number; endMs: number }, { pauseMs = 450, padMs = 100 } = {}): SpeechToken[] {
  const list = words.filter((w) => w.endMs > range.startMs && w.startMs < range.endMs && w.text.trim());
  const tokens: SpeechToken[] = list.map((w) => ({ kind: 'word', text: w.text.trim(), startMs: Math.max(range.startMs, w.startMs), endMs: Math.min(range.endMs, w.endMs), mark: null }));
  markFillers(tokens);
  markRepeats(tokens);
  const out: SpeechToken[] = [];
  let cursor = range.startMs;
  const pause = (from: number, to: number, head: boolean, tail: boolean) => {
    // 停顿两侧留出气口，剪完不显得突兀
    const a = from + (head ? 0 : padMs), b = to - (tail ? 0 : padMs);
    if (to - from >= pauseMs && b - a >= 100) out.push({ kind: 'pause', text: `${((to - from) / 1000).toFixed(1)}s`, startMs: Math.round(a), endMs: Math.round(b), mark: 'pause' });
  };
  for (const t of tokens) { pause(cursor, t.startMs, cursor === range.startMs, false); out.push(t); cursor = Math.max(cursor, t.endMs); }
  pause(cursor, range.endMs, false, true);
  return out;
}

const isolated = (tokens: SpeechToken[], from: number, to: number) => {
  const before = tokens[from - 1], after = tokens[to];
  const left = !before || tokens[from]!.startMs - before.endMs > 180 || /[，。！？,.!?…]$/.test(before.text);
  const right = !after || after.startMs - tokens[to - 1]!.endMs > 180 || /[，。！？,.!?…]$/.test(tokens[to - 1]!.text);
  return left && right;
};
function markFillers(tokens: SpeechToken[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const word = normalizeText(tokens[i]!.text);
    if (FILLERS_EN.includes(word)) { tokens[i]!.mark = 'filler'; continue; }
    for (const filler of FILLERS_ZH) {
      let text = '', j = i;
      while (j < tokens.length && text.length < filler.length) text += normalizeText(tokens[j++]!.text);
      if (text !== filler || (NEED_PAUSE.has(filler) && !isolated(tokens, i, j))) continue;
      for (let k = i; k < j; k++) tokens[k]!.mark = 'filler';
      i = j - 1;
      break;
    }
  }
}
/** 口误重说：「我们今天 我们今天来」保留后一遍。叠词（慢慢、谢谢）不算 */
function markRepeats(tokens: SpeechToken[]): void {
  const key = tokens.map((t) => normalizeText(t.text));
  for (let i = 0; i < tokens.length; i++) {
    for (let n = Math.min(12, Math.floor((tokens.length - i) / 2)); n >= 1; n--) {
      const a = key.slice(i, i + n), text = a.join('');
      if (!text || a.some((x, k) => x !== key[i + n + k])) continue;
      if (isCjk(text) ? text.length < 2 : n < 1 || text.length < 2) continue;
      // 两字词紧挨着重复（研究研究）是正常说法，需有停顿才算重说
      if (isCjk(text) && text.length === 2 && tokens[i + n]!.startMs - tokens[i + n - 1]!.endMs < 120) continue;
      for (let k = i; k < i + n; k++) tokens[k]!.mark ??= 'repeat';
      i += n - 1;
      break;
    }
  }
}

/** 选中的单元合并为要删除的区间；相邻删除的词之间的空隙一并去掉 */
export function cutRanges(tokens: readonly SpeechToken[], removed: ReadonlySet<number>): { startMs: number; endMs: number }[] {
  const out: { startMs: number; endMs: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!removed.has(i)) continue;
    let j = i; while (removed.has(j + 1)) j++;
    const first = tokens[i]!, last = tokens[j]!, before = tokens[i - 1], after = tokens[j + 1];
    // 删词时从前后空隙中点切，避免残留半个音
    const startMs = first.kind === 'word' && before ? Math.round((before.endMs + first.startMs) / 2) : first.startMs;
    const endMs = last.kind === 'word' && after ? Math.round((last.endMs + after.startMs) / 2) : last.endMs;
    if (endMs - startMs >= 40) out.push({ startMs, endMs });
    i = j;
  }
  return out;
}

const REASONS: Record<MarkKind, string> = { filler: '语气词', repeat: '重复', pause: '停顿' };
/** 给智能体读的逐字稿：语气词、重复和停顿单独成行并注明，其余按停顿和标点断行，每行都能直接用来剪 */
export function readableSpeech(tokens: readonly SpeechToken[], at: (ms: number) => number): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length;) {
    const first = tokens[i]!;
    let j = i + 1, text = first.text;
    while (j < tokens.length && first.kind === 'word' && tokens[j]!.kind === 'word' && tokens[j]!.mark === first.mark) {
      const last = tokens[j - 1]!, next = tokens[j]!;
      if (!first.mark && (/[，。！？,.!?…]$/.test(last.text) || next.startMs - last.endMs > 180 || j - i >= 24)) break;
      text += (isCjk(last.text) || isCjk(next.text) ? '' : ' ') + next.text;
      j++;
    }
    out.push(`${at(first.startMs)}-${at(tokens[j - 1]!.endMs)} ${first.mark ? `[${REASONS[first.mark]}] ` : ''}${text}`);
    i = j;
  }
  return out;
}
