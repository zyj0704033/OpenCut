/** 识别结果与字幕共用的词。时间单位毫秒，参照系由使用者决定（素材或时间线） */
export interface TimedWord { text: string; startMs: number; endMs: number }
export interface Segment { startMs: number; endMs: number; text: string; words: TimedWord[] }
export interface Cue { startMs: number; endMs: number; text: string; words?: TimedWord[] }

const CJK = '\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff';
const CJK_CHAR = new RegExp(`[${CJK}]`);
export const isCjk = (s: string): boolean => CJK_CHAR.test(s);
export const PUNCTUATION = /[\s，。！？；：、,.!?;:…"“”'‘’()（）【】《》「」『』—\-~～·]/;
const SENTENCE_END = /[。！？!?…]["”’」』）)]*$|\.["”’)]*$/;
const CLAUSE_END = /[，、；：,;:]["”’」』）)]*$/;
export const endsSentence = (s: string): boolean => SENTENCE_END.test(s.trim()) && !/\d\.$/.test(s.trim());
export const endsClause = (s: string): boolean => CLAUSE_END.test(s.trim());

/** 把词连成一行：西文之间留空格，中日韩之间不留 */
export function joinWords(words: readonly { text: string }[]): string {
  let out = '';
  for (const { text } of words) {
    const t = text.trim();
    if (!t) continue;
    if (out && !isCjk(out.at(-1)!) && !isCjk(t[0]!) && !PUNCTUATION.test(t[0]!) && !/[(“‘（《「『\s]$/.test(out)) out += ' ';
    out += t;
  }
  return out;
}
/** 占用的显示宽度：全角 1，半角 0.5 */
export const displayWidth = (s: string): number => [...s].reduce((n, c) => n + (/[\u1100-\uffff]/.test(c) ? 1 : 0.5), 0);
/** 比较用的规范形式：去标点空格、统一大小写与全半角 */
export const normalizeText = (s: string): string => [...s.normalize('NFKC').toLowerCase()].filter((c) => !PUNCTUATION.test(c)).join('');
/** 去掉句末标点；中文字幕习惯不带句末逗号句号 */
export const stripTrailing = (s: string): string => s.trim().replace(/[，。、；：,;:]+$/u, '').replace(/([^.])\.$/, '$1').trim();
/** 中文后面的半角标点改为全角：识别模型常混用 */
export const fullWidthPunctuation = (s: string): string => s.replace(/(?<=[\u3400-\u9fff])[,?!:;]/g, (c) => ({ ',': '，', '?': '？', '!': '！', ':': '：', ';': '；' })[c]!).replace(/(?<=[\u3400-\u9fff])\.(?!\w)/g, '。');
/** 识别结果把「10%」「R&D」「CapCut」拆开时，后一半没有前导空格：应与前一个词合为一体，字幕才不会从中间断开 */
export const continuesWord = (previous: string, raw: string): boolean => /[\x21-\x7e]$/.test(previous) && /^[\x21-\x7e]/.test(raw) && !/[,.!?;:)\]"']$/.test(previous);
