import type { Resource } from '@opencut/core';
import { useEffect, useRef } from 'react';
import { stickers } from '../stickers/index.ts';
import css from './content.module.css';
import { drawContent, enqueue, resourceItem } from './thumb.ts';

/** 内容资源的缩略图：进入视口才画；动态资源悬停时播放 */
export function ContentThumb({ resource, hovered }: { resource: Resource; hovered: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const art = resource.kind === 'sticker' ? stickers[resource.id] : undefined;
  // 贴纸静止时取一个有代表性的时刻，避免正好是淡入淡出的空帧
  const durationMs = resource.kind === 'textTemplate' ? resource.defaultDurationMs : art?.period || 1000, still = resource.kind === 'textTemplate' ? durationMs * 0.62 : durationMs * 0.42;
  const animated = resource.kind === 'textTemplate' || Boolean(art?.period), light = resource.kind === 'textStyle' ? 0.8 : 0.9;
  useEffect(() => {
    const canvas = ref.current!, item = resourceItem(resource);
    if (!item) return undefined;
    let alive = true;
    const draw = (timeMs: number) => drawContent(canvas, item, { timeMs, durationMs: art ? 60_000 : durationMs, fit: light });
    if (hovered && animated) {
      const start = performance.now();
      const loop = async () => { while (alive) { await draw((performance.now() - start) % durationMs); await new Promise((r) => requestAnimationFrame(r)); } };
      void loop();
      return () => { alive = false; enqueue(async () => { await draw(still); }); };
    }
    if (hovered) return undefined;
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); enqueue(async () => { if (alive) await draw(still); }); } }, { rootMargin: '120px' });
    observer.observe(canvas);
    return () => { alive = false; observer.disconnect(); };
  }, [resource, hovered, animated, durationMs, still, art, light]);
  return <canvas ref={ref} className={css.thumb} width={168} height={168} />;
}
export const contentThumb = (r: Resource, s: { hovered: boolean }) => <ContentThumb resource={r} hovered={s.hovered} />;
