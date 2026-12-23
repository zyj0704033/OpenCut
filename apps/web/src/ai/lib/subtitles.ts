import type { Cue, TimedWord } from './words.ts';

export type SubtitleFormat = 'srt' | 'vtt' | 'lrc' | 'ass' | 'txt';
export const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.lrc', '.ass', '.ssa'];

/** 按 BOM 与合法性判断编码：UTF-8 优先，其次国标编码 */
export function decodeText(bytes: ArrayBuffer): string {
  const b = new Uint8Array(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('gb18030').decode(bytes); }
}

const clock = (s: string): number => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,:](\d{1,3})$/.exec(s.trim());
  if (!m) return NaN;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]!.padEnd(3, '0'));
};
const stripTags = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();

/** 解析字幕文件，自动识别格式。解析不出任何内容时抛错，文案可直接展示 */
export function parseSubtitles(input: string): { format: SubtitleFormat; cues: Cue[] } {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const format: SubtitleFormat = /^\s*\[Script Info\]/im.test(text) || /^Dialogue:/m.test(text) ? 'ass' : /^WEBVTT/.test(text.trimStart()) ? 'vtt' : /-->/.test(text) ? 'srt' : /^\s*\[\d+:\d+/m.test(text) ? 'lrc' : 'txt';
  const cues = (format === 'ass' ? parseAss(text) : format === 'lrc' ? parseLrc(text) : format === 'txt' ? [] : parseArrow(text))
    .filter((c) => c.text && Number.isFinite(c.startMs) && c.endMs > c.startMs).sort((a, b) => a.startMs - b.startMs);
  if (!cues.length) throw new Error('没有在文件中找到字幕，支持 SRT、VTT、LRC、ASS 格式');
  return { format, cues };
}

function parseArrow(text: string): Cue[] {
  const cues: Cue[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[i]!);
    if (!m) continue;
    const body: string[] = [];
    // 有些文件字幕之间没有空行：遇到「序号 + 时间行」也结束
    for (i++; i < lines.length && lines[i]!.trim(); i++) {
      if (lines[i]!.includes('-->')) { i--; if (/^\d+$/.test(body.at(-1) ?? '')) body.pop(); break; }
      body.push(lines[i]!);
    }
    if (lines[i]?.includes('-->')) i--;
    cues.push({ startMs: clock(m[1]!), endMs: clock(m[2]!), text: stripTags(body.join('\n')) });
  }
  return cues;
}

function parseLrc(text: string): Cue[] {
  const offset = Number(/^\[offset:\s*([+-]?\d+)\]/im.exec(text)?.[1] ?? 0);
  const rows: { startMs: number; text: string; words?: TimedWord[] }[] = [];
  for (const line of text.split('\n')) {
    const stamps = [...line.matchAll(/\[(\d+:\d+(?:[.:]\d+)?)\]/g)].map((m) => clock(m[1]!.includes('.') || (m[1]!.match(/:/g)?.length ?? 0) > 1 ? m[1]! : `${m[1]}.0`));
    if (!stamps.length) continue;
    const body = line.replace(/\[[^\]]*\]/g, '');
    const marks = [...body.matchAll(/<(\d+:\d+[.:]\d+)>([^<]*)/g)].map((m) => ({ at: clock(m[1]!), text: m[2]! }));
    const words = marks.filter((w) => w.text.trim()).map((w): TimedWord => ({ text: w.text.trim(), startMs: w.at, endMs: marks.find((x) => x.at > w.at)?.at ?? w.at + 400 }));
    for (const at of stamps) rows.push({ startMs: Math.max(0, at - offset), text: stripTags(body), ...(words.length && stamps.length === 1 ? { words: words.map((w) => ({ ...w, startMs: w.startMs - offset, endMs: w.endMs - offset })) } : {}) });
  }
  rows.sort((a, b) => a.startMs - b.startMs);
  // 空行表示上一句到此为止
  return rows.map((r, i) => ({ ...r, endMs: Math.min(rows[i + 1]?.startMs ?? r.startMs + 5000, r.startMs + 10000) }));
}

function parseAss(text: string): Cue[] {
  const events = text.slice(Math.max(0, text.search(/^\[Events\]/im)));
  const columns = (/^Format:\s*(.+)$/im.exec(events)?.[1] ?? 'Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text').split(',').map((s) => s.trim().toLowerCase());
  const cues: Cue[] = [];
  for (const m of events.matchAll(/^Dialogue:\s*(.+)$/gim)) {
    const parts = m[1]!.split(','), fields = [...parts.slice(0, columns.length - 1), parts.slice(columns.length - 1).join(',')];
    const get = (k: string) => fields[columns.indexOf(k)] ?? '';
    const raw = get('text');
    if (/\\p[1-9]/.test(raw)) continue; // 绘图指令不是文字
    const startMs = clock(get('start')), endMs = clock(get('end'));
    const words: TimedWord[] = [];
    let cursor = startMs;
    for (const k of raw.matchAll(/\{[^}]*\\[kK][fo]?(\d+)[^}]*\}([^{]*)/g)) {
      const next = cursor + Number(k[1]) * 10, t = k[2]!.replace(/\\[Nnh]/g, ' ').trim();
      if (t) words.push({ text: t, startMs: cursor, endMs: next });
      cursor = next;
    }
    cues.push({ startMs, endMs, text: raw.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ').trim(), ...(words.length ? { words } : {}) });
  }
  return cues;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const split = (ms: number) => { const t = Math.max(0, Math.round(ms)); return { h: Math.floor(t / 3600000), m: Math.floor(t / 60000) % 60, s: Math.floor(t / 1000) % 60, ms: t % 1000 }; };
const srtTime = (ms: number, sep: string) => { const t = split(ms); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}${sep}${pad(t.ms, 3)}`; };
const cs = (ms: number) => Math.round(ms / 10) * 10;
const lrcTime = (ms: number) => { const t = split(cs(ms)); return `${pad(t.h * 60 + t.m)}:${pad(t.s)}.${pad(t.ms / 10)}`; };
const assTime = (ms: number) => { const t = split(cs(ms)); return `${t.h}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms / 10)}`; };

export interface FormatOptions { title?: string; width?: number; height?: number }
export function formatSubtitles(cues: readonly Cue[], format: SubtitleFormat, options: FormatOptions = {}): string {
  const list = [...cues].sort((a, b) => a.startMs - b.startMs);
  switch (format) {
    case 'srt': return list.map((c, i) => `${i + 1}\n${srtTime(c.startMs, ',')} --> ${srtTime(c.endMs, ',')}\n${c.text}\n`).join('\n');
    case 'vtt': return `WEBVTT\n\n${list.map((c) => `${srtTime(c.startMs, '.')} --> ${srtTime(c.endMs, '.')}\n${c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}\n`).join('\n')}`;
    case 'txt': return `${list.map((c) => c.text).join('\n')}\n`;
    case 'lrc': {
      const rows = list.flatMap((c, i) => {
        const line = `[${lrcTime(c.startMs)}]${c.words && c.words.length > 1 ? c.words.map((w) => `<${lrcTime(w.startMs)}>${w.text}`).join('') : c.text.replace(/\n/g, ' ')}`;
        const next = list[i + 1];
        return !next || next.startMs - c.endMs > 300 ? [line, `[${lrcTime(c.endMs)}]`] : [line];
      });
      return `${options.title ? `[ti:${options.title}]\n` : ''}${rows.join('\n')}\n`;
    }
    case 'ass': {
      const { width = 1920, height = 1080 } = options, size = Math.round(Math.min(width, height) * 0.055);
      const body = (c: Cue) => (c.words && c.words.length > 1
        ? c.words.map((w, i) => `{\\k${Math.max(1, Math.round(((c.words![i + 1]?.startMs ?? c.endMs) - (i ? w.startMs : c.startMs)) / 10))}}${w.text}`).join('')
        : c.text.replace(/\n/g, '\\N'));
      return `[Script Info]\nTitle: ${options.title ?? 'OpenCut'}\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Noto Sans CJK SC,${size},&H00FFFFFF,&H0000D4FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(1, Math.round(size / 12))},0,2,40,40,${Math.round(height * 0.08)},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${list.map((c) => `Dialogue: 0,${assTime(c.startMs)},${assTime(c.endMs)},Default,,0,0,0,,${body(c)}`).join('\n')}\n`;
    }
  }
}
