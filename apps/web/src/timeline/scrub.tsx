import { catalog, contains, formatTimecode, type Asset } from '@opencut/core';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { FrameSource, Renderer } from '@/contracts';
import { services } from '@/app/services.ts';
import { currentSequence, editorStore, useEditor } from '@/store';
import { pictureAt, thumbnail } from './media.ts';
import { bubble, dom } from './view.ts';
import css from './timeline.module.css';

const HEIGHT = 96;
/** 悬停预览专用的小渲染器，与主预览同一套渲染。编译着色器有成本，因此闲置较久才释放 */
const stage: { renderer: Renderer | null; frames: FrameSource | null; canvas: OffscreenCanvas | null; idle: number } = { renderer: null, frames: null, canvas: null, idle: 0 };
function release(): void { stage.renderer?.dispose(); stage.frames?.dispose(); stage.renderer = null; stage.frames = null; stage.canvas = null; }
let wanted: { timeMs: number; to: HTMLCanvasElement } | null = null, busy = false;

/** 画出时间线某一刻，只保留最新一次请求 */
async function renderAt(timeMs: number, to: HTMLCanvasElement): Promise<void> {
  wanted = { timeMs, to };
  if (busy) return;
  busy = true;
  try {
    while (wanted) {
      const job = wanted; wanted = null;
      clearTimeout(stage.idle);
      const { draft, sequenceId } = editorStore.getState(), dpr = Math.min(2, window.devicePixelRatio || 1), height = HEIGHT * dpr, width = Math.round((height * draft.canvas.width) / draft.canvas.height);
      if (!stage.renderer) {
        const { render, media, content, mattes, files } = services();
        stage.canvas = new OffscreenCanvas(width, height); stage.frames = media.createFrameSource();
        stage.renderer = render.createRenderer(stage.canvas, { frames: stage.frames, content, mattes, files, catalog });
      }
      stage.renderer.resize(width, height);
      await stage.renderer.render(draft, sequenceId, job.timeMs);
      if (job.to.isConnected && stage.canvas) { job.to.width = width; job.to.height = height; job.to.getContext('2d')!.drawImage(stage.canvas, 0, 0, width, height); job.to.dataset.ready = 'true'; job.to.dataset.time = String(Math.round(job.timeMs)); }
    }
  } catch (error) { console.warn('悬停预览失败', error); release(); } finally {
    busy = false;
    stage.idle = window.setTimeout(release, 120_000);
  }
}

/** 合成画面就绪之前，先用缩略图条里现成的画面顶上，悬停立刻有内容 */
function quickLook(timeMs: number, to: HTMLCanvasElement): void {
  const { draft } = editorStore.getState(), { tracks } = currentSequence();
  for (const track of [...tracks].reverse()) {
    const clip = track.hidden || track.type !== 'video' ? undefined : track.clips.find((c) => contains(c, timeMs)), from = clip && pictureAt(draft, clip, timeMs - clip.startMs);
    const image = from && thumbnail(from.asset, from.ms, 64, false).image;
    if (!image) continue;
    to.width = Math.round((HEIGHT * draft.canvas.width) / draft.canvas.height); to.height = HEIGHT;
    const k = Math.min(to.width / image.width, HEIGHT / image.height);
    to.getContext('2d')!.drawImage(image, (to.width - image.width * k) / 2, (HEIGHT - image.height * k) / 2, image.width * k, image.height * k);
    return;
  }
}

/** 标尺上方的气泡：悬停时显示该处画面，拖动时显示时长、时间码和边缘画面 */
export function ScrubBubble() {
  const value = bubble((s) => s.value), draft = useEditor((s) => s.draft), canvas = useRef<HTMLCanvasElement>(null);
  const scrubbing = value?.kind === 'scrub', timeMs = scrubbing ? value.timeMs : 0;
  useEffect(() => { const c = canvas.current; if (!scrubbing || !c) return; if (!c.dataset.ready) quickLook(timeMs, c); void renderAt(timeMs, c); }, [scrubbing, timeMs, draft]);
  if (!value) return null;
  const { fps, width, height } = draft.canvas, { area } = dom;
  // 宽度取内容的上限估计，靠近两侧时留在时间线范围内，不必读取布局
  const frameHeight = value.kind === 'scrub' ? Math.min(HEIGHT, (150 * height) / width) : 84, framed = value.kind === 'scrub' ? { w: width, h: height } : value.frame ? { w: value.frame.asset.width || 16, h: value.frame.asset.height || 9 } : null;
  const half = Math.max(value.kind === 'info' && !value.frame ? 90 : 48, framed ? (frameHeight * framed.w) / framed.h / 2 : 0) + 6;
  const style = { left: Math.min(area.right - half, Math.max(area.left + half, value.clientX)), top: area.top - 6 };
  return createPortal(
    <div className={css.bubble} style={style} data-testid="timeline-bubble" data-warn={(value.kind === 'info' && value.warn) || undefined}>
      {value.kind === 'scrub'
        ? <><canvas ref={canvas} className={css.scrubFrame} style={{ height: frameHeight, aspectRatio: `${width} / ${height}` }} /><div className={css.bubbleText}>{formatTimecode(value.timeMs, fps)}</div></>
        : <>{value.frame && <EdgeFrame {...value.frame} />}<div className={css.bubbleText}>{value.title}{value.detail && <span>{value.detail}</span>}{value.warn && value.detail && <em>已到尽头</em>}</div></>}
    </div>, document.body);
}

/** 裁剪边缘处的素材画面。上一张取完再取下一张，快速拖动时跳过中间的 */
function EdgeFrame({ asset, ms }: { asset: Asset; ms: number }) {
  const ref = useRef<HTMLCanvasElement>(null), state = useRef<{ next: { asset: Asset; ms: number } | null; busy: boolean }>({ next: null, busy: false }), at = Math.round(ms);
  useEffect(() => {
    const s = state.current;
    s.next = { asset, ms: at };
    if (s.busy) return;
    s.busy = true;
    void (async () => {
      while (s.next) {
        const job = s.next; s.next = null;
        const image = await services().media.getThumbnail(job.asset, job.ms, 160), c = ref.current;
        if (!c) break;
        if (!image?.width) continue;
        c.width = image.width; c.height = image.height;
        c.getContext('2d')!.drawImage(image, 0, 0);
      }
      s.busy = false;
    })();
  }, [asset, at]);
  return <canvas ref={ref} className={css.scrubFrame} style={{ height: 84, aspectRatio: `${asset.width || 16} / ${asset.height || 9}` }} />;
}
