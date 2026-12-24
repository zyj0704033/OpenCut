import { isDeepStrictEqual } from 'node:util';
import { DraftEditor, clipEnd, createDraft, encodeCamera, encodeObject, evenWords, parseDraft, serializeDraft, type Clip, type Draft, type RawCall } from '@opencut/core';
import { vi } from 'vitest';
import type { AppServices } from '@/contracts';
import { setServices } from '@/app/services.ts';
import { runAgent } from '@/ai/assistant/agent.ts';
import { flatten, type Batch } from '@/ai/assistant/batches.ts';
import { describeSituation } from '@/ai/assistant/context.ts';
import { ProviderError, type ChatProvider, type Message, type ToolOutcome, type Turn, type TurnRequest } from '@/ai/assistant/types.ts';
import type { PlanStep } from '@/ai/assistant/tools.ts';

/** 测试用的口播内容：每句的起止毫秒与文字，句间是停顿 */
export const SPEECH: [number, number, string][] = [
  [300, 2600, '大家好，今天聊聊这台相机。'], [3600, 6400, '先说外观，做工很扎实。'], [7000, 10200, '重点来了，价格只要三千块。'], [10900, 13600, '这个价格买到全画幅很划算。'], [15600, 18800, '最后记得点赞，我们下期见。'],
];
const RATE_TONE = 0.3;
/** 有话的地方是有声的音调，停顿处安静 */
function speechPcm(fromMs: number, toMs: number, rate: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(((toMs - fromMs) * rate) / 1000));
  for (let i = 0; i < out.length; i++) { const ms = fromMs + (i * 1000) / rate, on = SPEECH.some(([a, b]) => ms >= a && ms < b); out[i] = on ? Math.sin(i * 0.3) * RATE_TONE * (ms > 7000 && ms < 13600 ? 1.6 : 1) : 0.0005 * Math.sin(i); }
  return out;
}
export const transcriptSegments = (from = 0, to = Infinity) => SPEECH.filter(([a, b]) => b > from && a < to).map(([startMs, endMs, text]) => ({ startMs, endMs, text, words: evenWords(text, startMs, endMs).map((w) => ({ ...w })) }));

/** 浏览器里才有的部分用确定的假实现代替；其余（命令、分析算法、工具、循环）都是真的 */
export function installServices(): void {
  vi.stubGlobal('indexedDB', { open: () => { const r: { onerror?: () => void } = {}; queueMicrotask(() => r.onerror?.()); return r; } });
  const path = (n: number) => Array.from({ length: n }, (_, i) => ({ x: 0.3 + (0.4 * i) / n, y: 0.5, width: 0.2, height: 0.4, rotation: 0 }));
  setServices({
    media: {
      decodeAudio: async (asset: { hasAudio: boolean; durationMs: number }, o: { sampleRate?: number; fromMs?: number; toMs?: number } = {}) => (asset.hasAudio ? { sampleRate: o.sampleRate ?? 48000, channels: [speechPcm(o.fromMs ?? 0, o.toMs ?? asset.durationMs, o.sampleRate ?? 48000)] } : null),
      camera: { analyze: async (_: unknown, r: { startMs: number; endMs: number }) => { const n = Math.ceil((r.endMs - r.startMs) / 40); return encodeCamera(Array.from({ length: n }, (_x, i) => ({ x: 0.004 * Math.sin(i), y: 0.003 * Math.cos(i * 1.3), rotation: 0, scale: 1 })), { startMs: r.startMs, stepMs: 40 }); } },
    },
    tracker: { track: async (r: { startMs: number; endMs: number }) => ({ ...encodeObject(path(Math.ceil((r.endMs - r.startMs) / 40)), { startMs: r.startMs, stepMs: 40 }), lost: null }) },
  } as unknown as AppServices);
}

/** 常见素材：一段口播、一段空镜、三张照片 */
export function fixtureDraft(options: { transcript?: boolean; clips?: boolean; photosOnly?: boolean } = {}): Draft {
  const e = new DraftEditor(createDraft({ id: 'eval', name: '12月23日 20:00', ratio: '16:9' })), ok = (calls: RawCall[]) => { const r = e.run(calls); if (!r.ok) throw r.error; return r.results as Record<string, string>[]; };
  const asset = (type: string, name: string, over: object): RawCall => ({ name: 'add_asset', params: { type, name, source: { kind: 'file', key: name }, addedAtMs: e.draft.nextId, ...over } });
  const assets = ok([
    asset('video', '口播.mp4', { durationMs: 20_000, width: 1920, height: 1080, fps: 25, hasAudio: true, ...(options.transcript === false ? {} : { analysis: { language: 'zh', transcript: transcriptSegments() } }) }),
    asset('video', '海边空镜.mp4', { durationMs: 12_000, width: 1920, height: 1080, fps: 25 }),
    asset('image', '海边照片.jpg', { width: 1600, height: 1200 }), asset('image', '街景.jpg', { width: 1080, height: 1920 }), asset('image', '咖啡.jpg', { width: 1500, height: 1000 }),
  ]).map((r) => r.assetId!);
  if (options.clips === false) return e.draft;
  ok(options.photosOnly ? assets.slice(2).map((assetId): RawCall => ({ name: 'add_clip', params: { assetId, durationMs: 4000 } })) : assets.slice(0, 2).map((assetId): RawCall => ({ name: 'add_clip', params: { assetId } })));
  return e.draft;
}

export interface Reply { text?: string; calls?: { name: string; args: unknown }[] }
/** 脚本模型每一轮能看到的东西，与真模型相同：消息原文和工具结果 */
export interface Seen {
  request: string; state: string; results: ToolOutcome[];
  /** 最近一次结果的 JSON */
  json(i?: number): any;
  /** 从时间线摘要里按名称找片段 ID，找不到就让测试失败 */
  clip(name: string): string; asset(name: string): string;
}
export type Step = (s: Seen) => Reply;
/** apply_edits 的写法 */
export const edit = (label: string, ...commands: { name: string; params: object }[]): { name: string; args: unknown } => ({ name: 'apply_edits', args: { label, commands } });

export class ScriptedModel implements ChatProvider {
  readonly turns: { system: string; messages: Message[] }[] = [];
  private at = 0;
  private readonly steps: (Step | Error)[];
  constructor(steps: (Step | Error)[]) { this.steps = steps; }
  get finished(): boolean { return this.at >= this.steps.length; }
  async turn(r: TurnRequest): Promise<Turn> {
    this.turns.push({ system: r.system, messages: structuredClone([...r.messages]) });
    const step = this.steps[this.at++];
    if (step instanceof Error) throw step;
    const users = r.messages.filter((m) => m.role === 'user').map((m) => (m.role === 'user' ? m.text : '')), last = r.messages.at(-1)!, request = users.at(-1) ?? '', results = last.role === 'tool' ? last.results : [], state = [...users].reverse().find((t) => t.includes('<草稿状态>')) ?? '';
    const id = (pattern: RegExp, name: string) => { const m = pattern.exec(state); if (!m) throw new Error(`编辑现场里没有「${name}」：\n${state}`); return m[1]!; };
    const reply = step ? step({ request, state, results, json: (i = results.length - 1) => JSON.parse(results[i]!.content), clip: (name) => id(new RegExp(`(clip_\\d+) \\d+-\\d+ [^\\n]*"${name}`), name), asset: (name) => id(new RegExp(`(asset_\\d+) "${name}`), name) }) : { text: '（脚本已结束）' };
    const calls = (reply.calls ?? []).map((c, i) => ({ id: `call_${this.at}_${i}`, name: c.name, args: JSON.stringify(c.args) }));
    if (reply.text) r.onText(reply.text);
    return { text: reply.text ?? '', calls, stop: calls.length ? 'tools' : 'end', raw: null };
  }
  async listModels(): Promise<string[]> { return ['scripted']; }
}

export interface Outcome { before: Draft; draft: Draft; clips: Clip[]; main: Clip[]; texts: string[]; answer: string; failures: string[]; notices: string[]; plan: PlanStep[]; model: ScriptedModel; messages: Message[]; totalMs: number }
/**
 * 跑完一次请求并核对对任何方案都成立的要求：
 * 用户草稿全程不变；方案能作为一步应用并一步撤销；结果能通过草稿校验、存盘后重开不变。
 */
export async function runRequest(o: { say: string; draft: Draft; steps: (Step | Error)[]; selected?: string[]; headMs?: number; compactAt?: number; history?: Message[] }): Promise<Outcome> {
  const before = o.draft, scratch = new DraftEditor(before), batches: Batch[] = [], failures: string[] = [], notices: string[] = [], model = new ScriptedModel(o.steps), messages: Message[] = [...(o.history ?? [])];
  let plan: PlanStep[] = [], answer = '';
  const state = () => describeSituation(scratch.draft, { sequenceId: 'root', headMs: o.headMs ?? 0, selectedClipIds: o.selected ?? [] });
  messages.push({ role: 'user', text: `${state()}\n\n${o.say}` });
  await runAgent(model, messages, { scratch, sequenceId: 'root', signal: new AbortController().signal, onBatch: (b) => batches.push(b), onPlan: (p) => { plan = p; } }, {
    onText: (t) => { answer += t; }, onThinking: () => undefined, onTurnEnd: () => undefined, onToolStart: () => undefined, onToolEnd: (_, ok, note) => { if (!ok) failures.push(note); }, onNotice: (t) => notices.push(t),
  }, { state, ...(o.compactAt ? { compactAt: o.compactAt } : {}) });
  if (!model.finished) throw new Error('脚本没有走完');

  let draft = before;
  const calls = flatten(batches);
  if (calls.length) {
    const user = new DraftEditor(before), r = user.run(calls, { origin: 'ai', label: o.say });
    if (!r.ok) throw r.error;
    draft = r.draft;
    if (serializeDraft(draft) !== serializeDraft(scratch.draft)) throw new Error('一次应用的结果与方案预览不同');
    user.undo();
    if (JSON.stringify(user.draft.tracks) !== JSON.stringify(before.tracks) || user.history.position !== 0) throw new Error('一步撤销后没有还原');
    if (!isDeepStrictEqual(parseDraft(serializeDraft(draft)), JSON.parse(serializeDraft(draft)))) throw new Error('存盘重开后草稿变了');
  }
  const clips = draft.tracks.flatMap((t) => t.clips);
  return { before, draft, clips, main: draft.tracks.find((t) => t.main)!.clips, texts: clips.flatMap((c) => (c.type === 'text' ? [c.text.template?.slots.join('/') ?? c.text.content] : [])), answer, failures, notices, plan, model, messages, totalMs: Math.max(0, ...clips.map(clipEnd)) };
}
export { ProviderError };
