import { runTool, toolSpecs, type ToolContext } from './tools.ts';
import { systemPrompt } from './prompt.ts';
import { ProviderError, type ChatProvider, type Message, type ToolCall, type ToolOutcome } from './types.ts';

export interface AgentEvents {
  onText(delta: string): void;
  onThinking(): void;
  /** 模型说完一段，准备执行工具或结束 */
  onTurnEnd(): void;
  onToolStart(call: ToolCall): void;
  onToolEnd(call: ToolCall, ok: boolean, note: string): void;
}
const MAX_STEPS = 40;

/**
 * 一次请求的完整循环：模型 → 工具 → 结果交还模型，直到它不再调用工具。
 * messages 只追加；中途失败或取消时，把未完成的工具调用补上结果，保证历史始终可以继续。
 */
export async function runAgent(provider: ChatProvider, messages: Message[], context: ToolContext, events: AgentEvents): Promise<'done' | 'limit' | 'refusal'> {
  let truncated = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    context.signal.throwIfAborted();
    const turn = await provider.turn({ system: systemPrompt(), tools: toolSpecs(), messages, signal: context.signal, onText: events.onText, onThinking: events.onThinking });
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
