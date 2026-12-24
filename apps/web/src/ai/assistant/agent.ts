import { compact, measure } from './compact.ts';
import { runTool, toolSpecs, type ToolContext } from './tools.ts';
import { systemPrompt } from './prompt.ts';
import { ProviderError, type ChatProvider, type Message, type ToolCall, type ToolOutcome, type Turn } from './types.ts';

export interface AgentEvents {
  onText(delta: string): void;
  onThinking(): void;
  /** 模型说完一段，准备执行工具或结束 */
  onTurnEnd(): void;
  onToolStart(call: ToolCall): void;
  onToolEnd(call: ToolCall, ok: boolean, note: string): void;
  /** 等待重试、压缩对话等不需要用户处理的情况。restart 表示这一轮从头再来，已显示的半句话应收回 */
  onNotice?(text: string, restart: boolean): void;
}
export interface AgentOptions {
  /** 压缩对话时，用来接着做下去的最新草稿状态 */
  state(): string;
  /** 估算的对话长度达到这么多 token 就先压缩，避免越聊越慢、越贵 */
  compactAt?: number;
}
const MAX_STEPS = 60, COMPACT_AT = 160_000;

/**
 * 一次请求的完整循环：模型 → 工具 → 结果交还模型，直到它不再调用工具。
 * messages 只追加；中途失败或取消时，把未完成的工具调用补上结果，保证历史始终可以继续。
 * 对话太长时换成概要重新开始，草稿和已做的修改不受影响。
 */
export async function runAgent(provider: ChatProvider, messages: Message[], context: ToolContext, events: AgentEvents, options: AgentOptions): Promise<'done' | 'limit' | 'refusal'> {
  let truncated = 0, breaks = 0, squeezed = false;
  const squeeze = (reason: string) => { messages.splice(0, messages.length, compact(messages, options.state())); squeezed = true; events.onNotice?.(reason, true); };
  for (let step = 0; step < MAX_STEPS; step++) {
    context.signal.throwIfAborted();
    if (messages.length > 1 && measure(messages) > (options.compactAt ?? COMPACT_AT)) squeeze('对话较长，已整理成概要后继续');
    let turn: Turn;
    try {
      turn = await provider.turn({ system: systemPrompt(), tools: toolSpecs(), messages, signal: context.signal, onText: events.onText, onThinking: events.onThinking, onRetry: (text) => events.onNotice?.(text, false) });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      if (e.overflow && !squeezed && messages.length > 1) { squeeze('对话超出了模型的长度上限，已整理成概要后继续'); continue; }
      if (e.interrupted && breaks++ < 2) { events.onNotice?.('连接中断，正在重试', true); continue; }
      throw e;
    }
    breaks = 0; squeezed = false;
    events.onTurnEnd();
    if (turn.stop === 'refusal') return 'refusal';
    messages.push({ role: 'assistant', text: turn.text, calls: turn.calls, raw: turn.raw });
    if (!turn.calls.length) {
      if (turn.stop !== 'length') return 'done';
      if (++truncated > 2) throw new ProviderError('回复过长被截断，请把任务拆小一些');
      messages.push({ role: 'user', text: '你的回复被截断了，请继续。' });
      continue;
    }
    const results: ToolOutcome[] = [];
    try {
      for (const call of turn.calls) {
        context.signal.throwIfAborted();
        events.onToolStart(call);
        // 输出被截断时参数往往不完整，即使能解析也不能执行
        const run = turn.stop === 'length' ? { note: '输出被截断', outcome: { id: call.id, name: call.name, isError: true, content: JSON.stringify({ ok: false, error: { message: '输出过长被截断，本次调用没有执行，请分成几次较小的调用' } }) } } : await runTool(call, context);
        results.push(run.outcome);
        events.onToolEnd(call, !run.outcome.isError, run.note);
      }
    } finally {
      for (const call of turn.calls.slice(results.length)) results.push({ id: call.id, name: call.name, content: '{"ok":false,"error":{"message":"用户中止了操作，未执行"}}', isError: true });
      messages.push({ role: 'tool', results });
    }
  }
  return 'limit';
}
