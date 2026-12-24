import { formatTimecode, type Asset } from '@opencut/core';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { services } from '@/app/services.ts';
import { useEditor } from '@/store';
import { bubble, dom } from './view.ts';
import css from './timeline.module.css';

/** 标尺上方的气泡：悬停时显示时间码（画面在播放器中），拖动时显示时长、时间码和边缘画面 */
export function ScrubBubble() {
  const value = bubble((s) => s.value), fps = useEditor((s) => s.draft.canvas.fps);
  if (!value) return null;
  const { area } = dom;
  // 宽度取内容的上限估计，靠近两侧时留在时间线范围内，不必读取布局
  const asset = value.kind === 'info' ? value.frame?.asset : undefined, frameHeight = 84;
  const half = Math.max(value.kind === 'info' && !asset ? 90 : 48, asset ? (frameHeight * (asset.width || 16)) / (asset.height || 9) / 2 : 0) + 6;
  const style = { left: Math.min(area.right - half, Math.max(area.left + half, value.clientX)), top: area.top - 6 };
  return createPortal(
    <div className={css.bubble} style={style} data-testid="timeline-bubble" data-warn={(value.kind === 'info' && value.warn) || undefined}>
      {value.kind === 'scrub'
        ? <div className={css.bubbleText}>{formatTimecode(value.timeMs, fps)}</div>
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
