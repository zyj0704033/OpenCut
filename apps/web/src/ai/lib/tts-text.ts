import { isCjk } from './words.ts';

const DIGITS = '零一二三四五六七八九';
const spell = (s: string) => [...s].map((c) => DIGITS[Number(c)] ?? '').join('');
/** 整数读法：10203 → 一万零二百零三 */
export function readInteger(input: string): string {
  const s = input.replace(/^0+(?=\d)/, '');
  if (s.length > 16) return spell(s);
  if (s === '0') return '零';
  const groups: string[] = [];
  for (let end = s.length; end > 0; end -= 4) groups.unshift(s.slice(Math.max(0, end - 4), end));
  let out = '';
  groups.forEach((g, gi) => {
    let part = '', zero = false;
    [...g].forEach((c, i) => { const unit = ['', '十', '百', '千'][g.length - 1 - i]!; if (c === '0') { zero = part !== '' || out !== ''; return; } part += `${zero ? '零' : ''}${DIGITS[Number(c)]}${unit}`; zero = false; });
    if (part) out += part + ['', '万', '亿', '万亿'][groups.length - 1 - gi];
  });
  return out.replace(/^一十/, '十');
}
const readNumber = (s: string): string => { const [a, b] = s.replace(/,/g, '').split('.'); return readInteger(a!) + (b ? `点${spell(b)}` : ''); };
const UNITS: Record<string, string> = { kg: '千克', g: '克', km: '千米', cm: '厘米', mm: '毫米', m: '米', '℃': '摄氏度', '°C': '摄氏度', ml: '毫升', L: '升', 'km/h': '千米每小时', s: '秒', h: '小时', GB: 'G B', MB: 'M B', '°': '度' };
const N = '\\d+(?:,\\d{3})*(?:\\.\\d+)?';

/** 中文文本规范化：把数字、日期、单位和符号写成要读出来的字 */
export function normalizeChinese(text: string): string {
  return text.normalize('NFKC')
    .replace(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/g, (_, y: string, m: string, d: string) => `${spell(y)}年${readInteger(m)}月${readInteger(d)}日`)
    .replace(/(^|[^\w)])-(?=\d)/g, '$1负')
    .replace(/(\d{4})(?=年)/g, (_, y: string) => spell(y))
    .replace(/(?<!\d)([01]?\d|2[0-4]):([0-5]\d)(?::([0-5]\d))?(?!\d)/g, (_, h: string, m: string, s?: string) => `${readInteger(h)}点${m === '00' ? (s ? '零分' : '整') : `${m[0] === '0' ? '零' : ''}${readInteger(m)}分`}${s ? `${readInteger(s)}秒` : ''}`)
    .replace(new RegExp(`(${N})\\s*%`, 'g'), (_, n: string) => `百分之${readNumber(n)}`)
    .replace(/(\d+)\/(\d+)/g, (_, a: string, b: string) => `${readInteger(b)}分之${readInteger(a)}`)
    .replace(new RegExp(`[¥￥]\\s*(${N})`, 'g'), (_, n: string) => `${readNumber(n)}元`)
    .replace(new RegExp(`\\$\\s*(${N})`, 'g'), (_, n: string) => `${readNumber(n)}美元`)
    .replace(new RegExp(`(${N})\\s*(km/h|kg|km|cm|mm|ml|GB|MB|℃|°C|°|g|m|L|s|h)(?![A-Za-z])`, 'g'), (_, n: string, u: string) => readNumber(n) + UNITS[u]!)
    .replace(new RegExp(`(?<=\\d)\\s*[~～\\-–](?=\\d)`, 'g'), '到')
    .replace(/(?<![\d.])2(?=[个位只条次天倍种张家件岁遍本辆台套句段支集])/g, '两')
    .replace(/(?<![\d.])(0\d{2,}|1[3-9]\d{9})(?![\d.])/g, (_, n: string) => spell(n))
    .replace(new RegExp(N, 'g'), (n) => readNumber(n))
    .replace(/&/g, '和').replace(/\+/g, '加').replace(/=/g, '等于').replace(/@/g, ' at ').replace(/#/g, '井号')
    .replace(/[、；]/g, ',').replace(/，/g, ',').replace(/。/g, '.').replace(/：/g, ':').replace(/[《》「」『』【】\[\]()（）*_`]/g, ' ').replace(/……|\.{3,}/g, '…');
}

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
export function readEnglishInteger(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10) - 2]! + (n % 10 ? ` ${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${readEnglishInteger(n % 100)}` : ''}`;
  for (const [size, name] of [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const) if (n >= size) return `${readEnglishInteger(Math.floor(n / size))} ${name}${n % size ? ` ${readEnglishInteger(n % size)}` : ''}`;
  return '';
}
export function normalizeEnglish(text: string): string {
  return text.normalize('NFKC').replace(/[’‘]/g, "'").replace(/\$\s*([\d,]+(?:\.\d+)?)/g, '$1 dollars').replace(/%/g, ' percent').replace(/&/g, ' and ')
    .replace(/(\d{1,2}):(\d{2})/g, (_, h: string, m: string) => `${readEnglishInteger(Number(h))} ${m === '00' ? "o'clock" : readEnglishInteger(Number(m))}`)
    .replace(/\b(1[1-9]|20)(\d{2})\b(?!,\d)/g, (_, a: string, b: string) => (a === '20' && b[0] === '0' ? `two thousand${b === '00' ? '' : ` ${ONES[Number(b[1])]}`}` : `${readEnglishInteger(Number(a))} ${b === '00' ? 'hundred' : b[0] === '0' ? `oh ${ONES[Number(b[1])]}` : readEnglishInteger(Number(b))}`))
    .replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (s) => { const [a, b] = s.replace(/,/g, '').split('.'); const n = Number(a); return (n < 1e15 ? readEnglishInteger(n) : [...a!].map((c) => ONES[Number(c)]).join(' ')) + (b ? ` point ${[...b].map((c) => ONES[Number(c)]).join(' ')}` : ''); });
}

/** 长文按句子切成几十字一段，合成时逐段推进；段落过长会让语气变平 */
export function splitSentences(text: string, maxChars = 90): string[] {
  const parts = text.split(/(?<=[。！？!?…\n])|(?<=\.)(?=\s|$)/).map((s) => s.trim()).filter(Boolean);
  const pieces = parts.flatMap((p) => { if (p.length <= maxChars * 2) return [p]; const out: string[] = []; let rest = p; while (rest.length > maxChars * 2) { const at = Math.max(rest.lastIndexOf('，', maxChars * 1.5), rest.lastIndexOf(',', maxChars * 1.5), rest.lastIndexOf(' ', maxChars * 1.5)); const cut = at > maxChars / 2 ? at + 1 : maxChars; out.push(rest.slice(0, cut)); rest = rest.slice(cut); } return [...out, rest]; });
  const out: string[] = [];
  for (const p of pieces) { const last = out.at(-1); if (last && last.length + p.length <= maxChars) out[out.length - 1] = `${last}${isCjk(last) ? '' : ' '}${p}`; else out.push(p); }
  return out;
}

/** 发音词典：每行「词 音素 音素…」，直接在原文里查找，不展开成对象 */
export class Lexicon {
  private readonly text: string;
  constructor(text: string) { this.text = `\n${text.replace(/\r/g, '')}\n`; }
  get(word: string): string[] | null {
    const at = this.text.indexOf(`\n${word} `);
    if (at < 0) return null;
    const from = at + word.length + 2;
    return this.text.slice(from, this.text.indexOf('\n', from)).split(' ');
  }
}

const tone = (p: readonly string[] | undefined) => p?.at(-1) ?? '';
const withTone = (p: readonly string[], t: string) => [...p.slice(0, -1), t];
/** first：词的开头。词典只收多音词，普通词由单字拼出，词界以分词结果为准 */
interface Unit { word: string; phones: string[]; first: boolean }
/** 变调：一、不随后字变调；单字三声连读时前字读二声 */
function sandhi(units: Unit[]): void {
  units.forEach((u, i) => {
    const next = units[i + 1];
    const first = next?.phones.find((p) => /^[1-5]$/.test(p));
    if (u.word === '不' && first === '4') u.phones = withTone(u.phones, '2');
    else if (u.word === '一' && next && !/^[零一二三四五六七八九十百千万亿点年月日]/.test(next.word) && !/[第十百千万零]$/.test(units[i - 1]?.word ?? '')) u.phones = withTone(u.phones, first === '4' ? '2' : '4');
    else if (tone(u.phones) === '3' && first === '3' && u.word.length === 1) u.phones = withTone(u.phones, '2');
  });
}
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function chineseUnits(text: string, zh: Lexicon): Unit[] {
  const out: Unit[] = [];
  for (const { segment } of segmenter.segment(text)) {
    for (let i = 0; i < segment.length;) {
      let n = Math.min(8, segment.length - i), phones: string[] | null = null;
      while (n > 0 && !(phones = zh.get(segment.slice(i, i + n)))) n--;
      if (phones) out.push({ word: segment.slice(i, i + n), phones, first: i === 0 });
      i += Math.max(1, n);
    }
  }
  sandhi(out);
  return out;
}
function englishPhones(word: string, en: Lexicon): string[] {
  const lower = word.toLowerCase();
  const spelled = () => [...lower].flatMap((c) => en.get(c) ?? []);
  if (/^[A-Z]{2,5}$/.test(word) && !en.get(lower)) return spelled();
  const direct = en.get(lower) ?? en.get(lower.replace(/'/g, ''));
  if (direct) return direct;
  // 词典外的词：去常见词尾再查，仍没有则按两个已知词拼接，最后才逐字母读
  for (const [suffix, stem, phones] of [["'s", '', ['z']], ['s', '', ['z']], ['es', '', ['ᵻ', 'z']], ['ed', '', ['d']], ['ed', 'e', ['d']], ['ing', '', ['ɪ', 'ŋ']], ['ing', 'e', ['ɪ', 'ŋ']], ['ly', '', ['l', 'i']], ['er', '', ['ə', 'ɹ']]] as const) {
    if (!lower.endsWith(suffix) || lower.length < suffix.length + 3) continue;
    const base = en.get(lower.slice(0, -suffix.length) + stem);
    if (base) return [...base, ...phones];
  }
  for (let i = lower.length - 3; i >= 3; i--) { const a = en.get(lower.slice(0, i)), b = en.get(lower.slice(i)); if (a && b) return [...a, ...b]; }
  return spelled();
}

/** 文字 → 音素串。en 仅在含西文时需要 */
export function phonemize(input: string, zh: Lexicon, en: Lexicon | null): string {
  const text = isCjk(input) ? normalizeChinese(input) : normalizeEnglish(input);
  let out = '';
  for (const m of text.matchAll(/([\u3400-\u9fff]+)|([A-Za-z][A-Za-z']*)|([,.!?:;…—"“”])|(\s+|.)/g)) {
    if (m[1]) {
      if (out && !/[\s,.!?:;…—"“”/]$/.test(out)) out += ' ';
      out += chineseUnits(m[1], zh).map((u, i) => (i && u.first ? '/' : '') + u.phones.join('')).join('');
    } else if (m[2]) {
      const phones = en ? englishPhones(m[2], en).join('') : '';
      if (phones) out += (out && !/[\s"“]$/.test(out) ? ' ' : '') + phones;
    } else if (m[3]) out = `${out.trimEnd()}${m[3]}${/[“"]/.test(m[3]) ? '' : ' '}`;
    else if (/[,.!?:;…]$/.test(out)) out += ' ';
  }
  return out.trim();
}
