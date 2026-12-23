import './canvas-stub.ts';
import { TextBodySchema, type Caption, type TextBody } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { FontLibrary } from '@/content/text/fonts.ts';
import { activeWord, wordSpans } from '@/content/text/highlight.ts';
import { layoutText } from '@/content/text/layout.ts';

const CANVAS = { width: 1000, height: 1000 }, fonts = new FontLibrary(null);
type Input = Omit<Partial<TextBody>, 'style'> & { style?: Partial<TextBody['style']> };
const layout = (body: Input, canvas = CANVAS) => layoutText(TextBodySchema.parse({ ...body, style: { fontSize: 10, ...body.style } }), canvas, fonts);
const lines = (l: ReturnType<typeof layout>) => l.lines.map((_, i) => l.glyphs.filter((g) => g.line === i).map((g) => g.ch).join(''));

describe('排版', () => {
  it('按画布宽度换行，标点不落在行首', () => {
    const l = layout({ content: '一二三四五六七八九，十', style: { maxWidth: 0.9 } });
    expect(l.lines.length).toBe(2);
    expect(lines(l)[1]![0]).not.toBe('，');
  });
  it('英文在单词间断行', () => { for (const line of lines(layout({ content: 'hello wonderful world again', style: { maxWidth: 0.6 } }))) expect(['hello', 'wonderful', 'world', 'again'].some((w) => line.trim().endsWith(w))).toBe(true); });
  it('关闭自动换行后保持一行', () => expect(layout({ content: '一二三四五六七八九十一二三四五六七八九十', style: { maxWidth: null } }).lines.length).toBe(1));
  it('左右对齐时行的边缘一致', () => {
    const at = (align: 'left' | 'right') => layout({ content: '一二三四\n五六', style: { align } }).lines;
    const [a, b] = at('left'), [c, d] = at('right');
    expect(a!.x - a!.width / 2 === b!.x - b!.width / 2 || a!.x === b!.x).toBe(true);
    expect(Math.abs(c!.x + c!.width - (d!.x + d!.width)) < 0.01 || Math.abs(c!.x + c!.width / 2 - (d!.x + d!.width / 2)) < 0.01).toBe(true);
  });
  it('竖排从右向左分列', () => {
    const l = layout({ content: '一二\n三四', style: { direction: 'vertical' } }), find = (ch: string) => l.glyphs.find((g) => g.ch === ch)!;
    expect(find('一').x).toBeGreaterThan(find('三').x);
    expect(find('二').y).toBeGreaterThan(find('一').y);
    expect(find('一').y).toBeCloseTo(find('三').y);
  });
  it('弯曲使两端旋转方向相反', () => { const g = layout({ content: '弯曲的一行字', style: { curve: 120 } }).glyphs; expect(Math.sign(g[0]!.rotation)).toBe(-Math.sign(g.at(-1)!.rotation)); expect(Math.abs(g[0]!.rotation)).toBeGreaterThan(0.3); });
  it('局部样式只影响选中的字', () => {
    const g = layout({ content: '普通重点', runs: [{ start: 2, end: 4, style: { color: '#ff0000', fontSize: 20 } }] }).glyphs;
    expect(g[0]!.style.color).toBe('#ffffff'); expect(g[2]!.style.color).toBe('#ff0000'); expect(g[2]!.style.size).toBeCloseTo(g[0]!.style.size * 2);
  });
  it('组合表情算一个字', () => expect(layout({ content: '👨‍👩‍👧好' }).glyphs.length).toBe(2));
  it('空文字不报错', () => expect(layout({ content: '' }).glyphs.length).toBe(0));
});

describe('逐词高亮', () => {
  const caption = (words: Caption['words']): Caption => ({ groupId: 'g', language: 'zh', words, highlight: { mode: 'color', color: '#ffd400', boxColor: '#ff3b5c' } });
  it('标点并入前一个词，词与词相接', () => {
    const l = layout({ content: '你好，世界' }), s = wordSpans('你好，世界', caption([{ text: '你好', startMs: 0, endMs: 500 }, { text: '世界', startMs: 600, endMs: 1000 }]), 1000, l);
    expect(s.map((x) => [x.from, x.to])).toEqual([[0, 3], [3, 5]]);
    expect(activeWord(s, 550)).toBe(0); expect(activeWord(s, 700)).toBe(1); expect(activeWord(s, -10)).toBe(-1);
  });
  it('没有逐词时间时均分全长', () => { const l = layout({ content: '今天天气' }), s = wordSpans('今天天气', caption([]), 4000, l); expect(s[0]!.startMs).toBe(0); expect(s.at(-1)!.to).toBe(4); expect(s.at(-1)!.endMs).toBe(4000); });
});
