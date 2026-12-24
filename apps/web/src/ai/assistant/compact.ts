import type { Message } from './types.ts';

/** 用户消息中的草稿状态由 context 生成，只对当时有意义 */
const STATE = /<草稿状态>[\s\S]*?<\/草稿状态>\n?/g;
const DIGEST = /^<此前对话>\n([\s\S]*?)\n<\/此前对话>/;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 粗略估算 token 数：汉字约 0.7 个，其余约每 3.5 个字符一个，一张图约 400 个 */
export function measure(messages: readonly Message[]): number {
  let cjk = 0, other = 0, images = 0;
  const add = (s: string) => { for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x2e80) cjk++; else other++; };
  for (const m of messages) {
    if (m.role === 'user') { add(m.text); images += m.images?.length ?? 0; } else if (m.role === 'assistant') { add(m.text); for (const c of m.calls) add(c.args); } else for (const r of m.results) { add(r.content); images += r.images?.length ?? 0; }
  }
  return Math.round(cjk * 0.7 + other / 3.5 + images * 400);
}

/** 做过什么：每批修改留一行，方便接着做 */
function describe(name: string, args: string, result: string, failed: boolean): string {
  const read = (s: string) => { try { return JSON.parse(s) as Record<string, unknown>; } catch { return {}; } };
  const input = read(args), output = read(result);
  if (failed) return `${name} 失败：${cut(String((output.error as { message?: string } | undefined)?.message ?? result), 100)}`;
  if (name === 'apply_edits') return `apply_edits ${input.dryRun ? '试运行 ' : ''}${typeof input.label === 'string' ? `「${input.label}」` : ''}：${cut(((output.changes as string[] | undefined) ?? []).join('；'), 400)}`;
  return `${name} ${cut(args, 120)} → ${cut(typeof output.summary === 'string' ? output.summary : result, 300)}`;
}

/**
 * 把整段对话换成一条概要消息，作为新对话的开头。不再调用模型：
 * 用户的要求尽量保留原话，助手的说明和工具结果从旧到新逐步从简，草稿以最新状态为准。
 */
export function compact(messages: readonly Message[], state: string, limit = 14_000): Extract<Message, { role: 'user' }> {
  const lines: { text: string; keep: boolean }[] = [];
  let pending = false;
  for (const [i, m] of messages.entries()) {
    if (m.role === 'user') {
      const text = m.text.replace(STATE, '').trim(), old = DIGEST.exec(text), rest = old ? text.slice(old[0].length).trim() : text;
      if (old) lines.push(...old[1]!.split('\n').map((t) => ({ text: t, keep: t.startsWith('用户：') })));
      if (rest && !old) { lines.push({ text: `用户：${cut(rest.replace(/\s*\n\s*/g, ' '), i === messages.length - 1 ? 20_000 : 1500)}`, keep: true }); pending = true; }
    } else if (m.role === 'assistant') {
      if (m.text.trim()) lines.push({ text: `助手：${cut(m.text.trim().replace(/\s*\n\s*/g, ' '), 500)}`, keep: false });
      pending = m.calls.length > 0;
    } else for (const r of m.results) {
      const asked = messages[i - 1], call = asked?.role === 'assistant' ? asked.calls.find((c) => c.id === r.id) : undefined;
      lines.push({ text: `助手做了 ${describe(r.name, call?.args ?? '', r.content, r.isError)}`, keep: false });
    }
  }
  // 超出长度时先丢最早的过程记录，用户的话最后才丢
  let size = lines.reduce((n, l) => n + l.text.length + 1, 0);
  for (const wanted of [false, true]) for (let i = 0; i < lines.length - 6 && size > limit;) { if (lines[i]!.keep === wanted) { size -= lines[i]!.text.length + 1; lines.splice(i, 1); } else i++; }
  const last = messages.at(-1), images = last?.role === 'user' ? last.images : undefined;
  return { role: 'user', ...(images ? { images } : {}), text: `<此前对话>\n${lines.map((l) => l.text).join('\n')}\n</此前对话>\n以上是此前对话的概要，原文已略去。\n${state}\n${pending ? '请接着完成用户最后的要求，已经做完的部分不要重复。' : '请等待用户的下一条要求。'}` };
}
