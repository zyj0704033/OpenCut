import { describe, expect, it } from 'vitest';
import { Lexicon, normalizeChinese, normalizeEnglish, phonemize, readInteger, splitSentences } from '@/ai/lib/tts-text.ts';

describe('朗读文本', () => {
  it.each([['0', '零'], ['10', '十'], ['15', '十五'], ['110', '一百一十'], ['1005', '一千零五'], ['10203', '一万零二百零三'], ['100000', '十万'], ['120000000', '一亿二千万'], ['100000001', '一亿零一']])('%s 读作 %s', (n, text) => expect(readInteger(n)).toBe(text));
  it.each([
    ['2026年12月23日', '二零二六年十二月二十三日'], ['2026-01-05', '二零二六年一月五日'], ['涨了15.5%', '涨了百分之十五点五'], ['下午3:05开会', '下午三点零五分开会'], ['8:00', '八点整'],
    ['价格¥1,299', '价格一千二百九十九元'], ['2个人', '两个人'], ['第2名', '第二名'], ['12个', '十二个'], ['电话13800138000', '电话一三八零零一三八零零零'], ['3-5天', '三到五天'], ['气温-3℃', '气温负三摄氏度'], ['跑了5km', '跑了五千米'], ['占1/3', '占三分之一'],
  ])('%s → %s', (from, to) => expect(normalizeChinese(from)).toBe(to));
  it('英文数字', () => {
    expect(normalizeEnglish('It has 12 tools')).toBe('It has twelve tools');
    expect(normalizeEnglish('in 2026, $5.50')).toContain('twenty twenty-six'.replace('-', ' '));
    expect(normalizeEnglish('$5.50')).toBe('five point five zero dollars');
  });
  it('长文按句切分，不丢字', () => {
    const text = `${'这是第一句话，内容不算长。'.repeat(12)}${'没有标点的超长句子'.repeat(40)}`, parts = splitSentences(text);
    expect(parts.join('')).toBe(text);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(180);
  });
  it('查词典、变调、词界与中英混排', () => {
    const zh = new Lexicon('你 ㄋ ㄧ 3\n好 ㄏ ㄠ 3\n你好 ㄋ ㄧ 2 ㄏ ㄠ 3\n不 ㄅ ㄨ 4\n是 ㄕ 十 4\n一 ㄧ 1\n下 ㄒ 压 4\n用 用 4'), en = new Lexicon('open ˈ O p ᵊ n\ncut k ˈ ʌ t\na ˈ A\ni ˈ I');
    expect(phonemize('你好，不是', zh, en)).toBe('ㄋㄧ2ㄏㄠ3, ㄅㄨ2ㄕ十4');
    expect(phonemize('用OpenCut', zh, en)).toBe('用4 ˈOpᵊnkˈʌt');
    expect(phonemize('AI', zh, en)).toBe('ˈAˈI');
  });
});
