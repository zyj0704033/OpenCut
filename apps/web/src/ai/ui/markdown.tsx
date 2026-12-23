import type { ReactNode } from 'react';
import { describeSpan, revealClip } from '../assistant/store.ts';
import css from './ai.module.css';

/** 行内：加粗、代码、可点击的片段 ID */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\bclip_\d+\b)/g).map((part, i) => {
    const code = /^`([^`]+)`$/.exec(part)?.[1], id = /^clip_\d+$/.exec(code ?? part)?.[0];
    if (id) return <button key={i} type="button" className={css.clipRef} title={describeSpan(id)} onClick={() => revealClip(id)}>{id}</button>;
    if (code) return <code key={i}>{code}</code>;
    return /^\*\*[^*]+\*\*$/.test(part) ? <strong key={i}>{inline(part.slice(2, -2))}</strong> : part;
  });
}
/** 助手回复的轻量排版：段落、列表、标题、代码块。只生成文本节点，不解析 HTML */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [], lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('```')) { const from = ++i; while (i < lines.length && !lines[i]!.startsWith('```')) i++; blocks.push(<pre key={from}>{lines.slice(from, i).join('\n')}</pre>); continue; }
    const item = /^\s*(?:[-*•]|(\d+)[.)、])\s+(.*)/.exec(line);
    if (item) {
      const from = i, ordered = item[1] !== undefined, rows: string[] = [];
      for (; i < lines.length; i++) { const m = /^\s*(?:[-*•]|\d+[.)、])\s+(.*)/.exec(lines[i]!); if (!m) break; rows.push(m[1]!); }
      i--;
      const children = rows.map((r, k) => <li key={k}>{inline(r)}</li>);
      blocks.push(ordered ? <ol key={from} start={Number(item[1])}>{children}</ol> : <ul key={from}>{children}</ul>);
      continue;
    }
    const heading = /^#{1,4}\s+(.*)/.exec(line);
    if (heading) blocks.push(<h4 key={i}>{inline(heading[1]!)}</h4>);
    else if (line.trim()) blocks.push(<p key={i}>{inline(line)}</p>);
  }
  return <div className={css.markdown}>{blocks}</div>;
}
