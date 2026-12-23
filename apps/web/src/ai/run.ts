import { dispatchAll, editorStore } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { Notice, type FeatureContext, type FeatureResult } from './features/common.ts';
import { getSmartTool } from './features/index.ts';
import { runJob } from './jobs.ts';

/** 从界面执行智能功能：显示进度，完成后作为一步历史提交 */
export async function runFeature(title: string, run: (ctx: FeatureContext) => Promise<FeatureResult>, options: { silent?: boolean } = {}): Promise<FeatureResult | null> {
  const { sequenceId, projectId } = editorStore.getState();
  let notice: string | null = null;
  const result = await runJob(title, async (job) => {
    try {
      // 处理期间时间线有改动就按最新内容重算：识别等耗时结果有缓存，重算很快
      for (let attempt = 0; ; attempt++) {
        const draft = editorStore.getState().committed, r = await run({ draft, sequenceId, job });
        if (editorStore.getState().committed === draft || editorStore.getState().projectId !== projectId || attempt >= 2) return r;
      }
    } catch (e) { if (!(e instanceof Notice)) throw e; notice = e.message; return null; }
  });
  if (notice) { toast.info(notice); return null; }
  if (!result || editorStore.getState().projectId !== projectId) return null;
  if (!result.calls.length) { toast.info(result.summary); return result; }
  const r = dispatchAll(result.calls, { label: result.label, silent: true });
  if (!r.ok) { toast.error(`${title}没有完成：${r.error.message}`); return null; }
  if (!options.silent) toast.success(result.summary);
  return result;
}
/** 按名称执行智能工具，参数经过与 AI 调用相同的校验 */
export function runSmartTool(name: string, params: Record<string, unknown> = {}): Promise<FeatureResult | null> {
  const tool = getSmartTool(name)!;
  return runFeature(tool.title, (ctx) => tool.run(ctx, tool.params.parse(params)));
}
