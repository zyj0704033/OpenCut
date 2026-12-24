import { catalog, executeCommands, type Draft, type RawCall } from '@opencut/core';
import { flatten } from '../assistant/batches.ts';
import type { JobContext } from '../jobs.ts';
import { Notice, type FeatureContext, type FeatureResult } from './common.ts';

export interface StepReport { title: string; state: 'running' | 'ok' | 'skipped'; note: string }

/**
 * 把几个智能功能串成一条流程：每一步在前一步的结果上继续，最后合成一次修改。
 * 可选步骤条件不满足（如没有人声）时跳过并说明，不影响其余步骤。
 */
export class Recipe {
  draft: Draft;
  readonly notes: string[] = [];
  readonly skipped: string[] = [];
  private readonly ctx: FeatureContext;
  private readonly batches: { calls: RawCall[] }[] = [];
  private readonly total: number;
  private done = 0;
  constructor(ctx: FeatureContext, weights: readonly number[]) { this.ctx = ctx; this.draft = ctx.draft; this.total = weights.reduce((a, b) => a + b, 0) || 1; }

  /** 立即执行一组命令，返回各命令的结果 */
  apply(calls: readonly RawCall[]): readonly Record<string, unknown>[] {
    if (!calls.length) return [];
    const r = executeCommands(this.draft, calls, catalog);
    if (!r.ok) throw new Error(`${r.error.message}（${calls[Number(/^commands\[(\d+)\]/.exec(r.error.path ?? '')?.[1] ?? 0)]?.name ?? ''}）`);
    this.draft = r.draft;
    this.batches.push({ calls: [...calls] });
    return r.results as Record<string, unknown>[];
  }
  async step(title: string, weight: number, run: (ctx: FeatureContext) => Promise<Pick<FeatureResult, 'calls' | 'summary'>>, required = false): Promise<boolean> {
    const from = this.done / this.total, to = (this.done += weight) / this.total, { job } = this.ctx, at = (r: number) => from + (to - from) * r;
    job.signal.throwIfAborted();
    this.ctx.onStep?.({ title, state: 'running', note: '' });
    job.update(title, from);
    const inner: JobContext = {
      signal: job.signal,
      update: (detail, ratio) => job.update(`${title}：${detail}`, ratio === null || ratio === undefined ? from : at(ratio)),
      worker: (label, a = 0, b = 1) => job.worker(`${title}：${label}`, at(a), at(b)),
    };
    try {
      const r = await run({ ...this.ctx, draft: this.draft, job: inner });
      this.apply(r.calls);
      if (r.summary) this.notes.push(r.summary);
      this.ctx.onStep?.({ title, state: 'ok', note: r.summary });
      return true;
    } catch (e) {
      if (!(e instanceof Notice) || required) throw e;
      this.skipped.push(`${title}（${e.message}）`);
      this.ctx.onStep?.({ title, state: 'skipped', note: e.message });
      return false;
    }
  }
  finish(label: string, data?: unknown): FeatureResult {
    if (!this.batches.length) throw new Notice(this.skipped.length ? `没有可以处理的内容：${this.skipped.join('；')}` : '没有可以处理的内容');
    return { calls: flatten(this.batches), label, summary: `${this.notes.join('；')}${this.skipped.length ? `。跳过：${this.skipped.join('；')}` : ''}`, ...(data === undefined ? {} : { data }) };
  }
}
