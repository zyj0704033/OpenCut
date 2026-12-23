import { type Asset, type Clip, type Cutout, type VideoClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { editorStore, playbackStore } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { runJob, isAbort } from './jobs.ts';
import { mattes, sourceKey } from './matte.ts';

/** 已处理完的区间，避免反复检查 */
const finished = new Map<string, { startMs: number; endMs: number }[]>();
let running = false;

type Work = { asset: Asset; target: Cutout['target']; startMs: number; endMs: number; clipId: string };
/** 找出打开了抠像、但还没有算好遮罩的画面区间；图片和定格只有一帧 */
function pendingWork(): Work | null {
  const { committed: draft } = editorStore.getState();
  const clips: Clip[] = [...draft.tracks, ...Object.values(draft.compounds).flatMap((c) => c.tracks)].flatMap((t) => t.clips);
  for (const c of clips) {
    if ((c.type !== 'video' && c.type !== 'image') || !c.cutout || c.disabled) continue;
    const still = c.type === 'image' ? 0 : c.freezeMs, asset = draft.assets[c.assetId], startMs = still ?? (c as VideoClip).source.startMs, endMs = still !== null ? still + 1 : startMs + (c as VideoClip).source.durationMs;
    if (!asset || (finished.get(`${sourceKey(asset)}|${c.cutout.target}`) ?? []).some((r) => r.startMs <= startMs && r.endMs >= endMs)) continue;
    return { asset, target: c.cutout.target, startMs, endMs, clipId: c.id };
  }
  return null;
}

/** 打开抠像后在后台逐帧算好遮罩并存在本机，之后播放和导出都直接取用 */
export function installCutoutPrebuild(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => { clearTimeout(timer); timer = setTimeout(() => void run(), 600); };
  editorStore.subscribe((s, p) => { if (s.committed !== p.committed) check(); });
  let told: Error | null = null;
  mattes.onReady(() => {
    if (mattes.lastError && mattes.lastError !== told) { told = mattes.lastError; toast.error(`智能抠像不可用：${told.message}`); return; }
    services().media.player.refresh();
  });
}
async function run(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let work = pendingWork(); work; work = pendingWork()) if (!(await prebuild(work))) return;
  } finally { running = false; }
}
async function prebuild({ asset, target, startMs, endMs, clipId }: Work): Promise<boolean> {
  const scope = `${sourceKey(asset)}|${target}`, done = () => finished.set(scope, [...(finished.get(scope) ?? []), { startMs, endMs }]);
  const frames = services().media.createFrameSource(), step = 1000 / (asset.fps || 30);
  const needed = () => { const { committed: d } = editorStore.getState(); return [...d.tracks, ...Object.values(d.compounds).flatMap((c) => c.tracks)].some((t) => t.clips.some((c) => c.id === clipId && 'cutout' in c && c.cutout?.target === target)); };
  try {
    const result = await runJob('智能抠像', async (job) => {
      const have = await mattes.storedKeys(`${scope}|`), count = Math.ceil((endMs - startMs) / step);
      let last = '';
      for (let i = 0; i < count; i++) {
        job.signal.throwIfAborted();
        // 抠像被关掉或片段已删除就不必再算
        if (i % 10 === 0 && !needed()) return 'dropped';
        // 播放时把算力让给实时预览
        while (playbackStore.getState().playing) { job.signal.throwIfAborted(); job.update('播放中，暂停处理', i / count); await new Promise((r) => setTimeout(r, 300)); }
        const sourceMs = Math.min(startMs + (i + 0.5) * step, endMs - 0.5), frame = await frames.getFrame({ asset, sourceMs, stream: 'ai-cutout' });
        if (!frame) continue;
        const key = mattes.key({ assetId: asset.id, frame, target });
        if (key === last || have.has(key) || mattes.has(key)) { last = key; if (i % 20 === 0) job.update('逐帧处理', i / count); continue; }
        last = key;
        await mattes.compute(key, mattes.shrink(frame), target, job.signal, { onProgress: (p) => { if (p.phase !== 'run') job.worker('识别主体')(p); } });
        job.update('逐帧处理', (i + 1) / count);
      }
      return 'done';
    }, { silent: true });
    if (result === 'done') done();
    return true;
  } catch (e) {
    // 取消后本次不再自动重来；播放时仍会按需计算
    done();
    return isAbort(e);
  } finally { frames.dispose(); }
}
