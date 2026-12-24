import { catalog, type Point, type TextClip } from '@opencut/core';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { dispatch, dispatchAll, editorStore } from '@/store';
import { call } from '@opencut/core';
import { hexToRgba } from '@/ui';
import { sessionStore } from '../state.ts';
import type { CanvasItem } from './canvas-items.ts';
import { patchRenderOptions } from '@/app/render-options.ts';
import css from './player.module.css';

const rgba = (hex: string, opacity = 1) => { const [r, g, b, a] = hexToRgba(hex); return `rgb(${r} ${g} ${b} / ${a * opacity})`; };

/** 在画布上直接改文字：编辑期间隐藏画面中的原文字，用样式接近的输入框代替 */
export function TextEditor({ item, origin, scale }: { item: CanvasItem; origin: Point; scale: number }) {
  const ref = useRef<HTMLDivElement>(null), clip = item.now as TextClip, { canvas } = editorStore.getState().draft;
  const { style } = clip.text, { transform } = clip, id = clip.id, original = useRef(clip.text.content);
  const size = (style.fontSize / 100) * Math.min(canvas.width, canvas.height) * transform.scale * scale;
  const finish = () => { if (sessionStore.getState().editingTextId === id) sessionStore.setState({ editingTextId: null }); };
  useLayoutEffect(() => { patchRenderOptions({ hiddenClipIds: new Set([id]) }); return () => patchRenderOptions({ hiddenClipIds: undefined }); }, [id]);
  useEffect(() => {
    const el = ref.current!;
    el.textContent = original.current;
    el.focus();
    const range = document.createRange(); range.selectNodeContents(el);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    return () => {
      // 清空文字等于放弃修改，避免留下看不见的空片段
      const now = editorStore.getState().committed.tracks.concat(...Object.values(editorStore.getState().committed.compounds).map((c) => c.tracks)).flatMap((t) => t.clips).find((c) => c.id === id);
      if (now?.type === 'text' && !now.text.content.trim()) dispatchAll([call('set_text', { clipId: id, content: original.current })], { silent: true });
    };
  }, [id]);
  const stroke = style.strokes[0], { gradient, shadow, glow, background } = style;
  const shadows = [
    ...(shadow ? [`${Math.cos((shadow.angle * Math.PI) / 180) * shadow.distance}em ${Math.sin((shadow.angle * Math.PI) / 180) * shadow.distance}em ${shadow.blur}em ${rgba(shadow.color, shadow.opacity)}`] : []),
    ...(glow ? [`0 0 ${glow.radius}em ${rgba(glow.color, glow.intensity)}`] : []),
  ];
  const family = catalog.getOf('font', style.fontId)?.family ?? `"OC ${style.fontId}", sans-serif`;
  return (
    <div className={css.textEdit} style={{ left: origin.x + item.box.cx * scale, top: origin.y + item.box.cy * scale, transform: `translate(-50%, -50%) rotate(${transform.rotation}deg) scale(${transform.stretchX}, ${transform.stretchY})` }}
      onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div ref={ref} contentEditable="plaintext-only" suppressContentEditableWarning role="textbox" aria-label="编辑文字" aria-multiline spellCheck={false}
        onInput={(e) => dispatch('set_text', { clipId: id, content: e.currentTarget.innerText.replace(/\n$/, '') }, { mergeKey: `text-${id}`, label: '修改文字' })}
        onBlur={finish} onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); e.stopPropagation(); finish(); } }}
        style={{
          fontFamily: family, fontSize: size, fontWeight: style.bold ? 700 : 400, fontStyle: style.italic ? 'italic' : 'normal', lineHeight: style.lineHeight, letterSpacing: `${style.letterSpacing}em`,
          textAlign: style.align, opacity: clip.opacity, maxWidth: style.maxWidth === null ? undefined : style.maxWidth * canvas.width * transform.scale * scale,
          textDecoration: [style.underline && 'underline', style.strikethrough && 'line-through'].filter(Boolean).join(' ') || undefined,
          color: gradient ? gradient.stops[0]!.color : style.color, caretColor: 'var(--accent)', textShadow: shadows.join(', ') || undefined,
          ...(stroke ? { WebkitTextStroke: `${stroke.width * 2}em ${rgba(stroke.color, stroke.opacity)}`, paintOrder: 'stroke fill' } : {}),
          ...(background ? { background: rgba(background.color, background.opacity), borderRadius: `${background.radius}em`, boxShadow: `0 0 0 ${background.paddingY}em ${rgba(background.color, background.opacity)}` } : {}),
        }} />
    </div>
  );
}
