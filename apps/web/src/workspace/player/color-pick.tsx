import type { Point } from '@opencut/core';
import { useEffect, useState } from 'react';
import { services } from '@/app/services.ts';
import { sessionStore, type ColorPick } from '../state.ts';
import css from './player.module.css';

/** 从画面取色：指针旁显示当前颜色，点击确定，Esc 或点到画面外取消 */
export function ColorPickLayer({ origin, width, height, pick }: { origin: Point; width: number; height: number; pick: ColorPick }) {
  const [at, setAt] = useState<{ x: number; y: number; color: string } | null>(null);
  const done = () => sessionStore.setState({ colorPick: null });
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); pick.onCancel(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [pick]);
  const read = (e: React.PointerEvent) => {
    const b = e.currentTarget.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, nx = (x - origin.x) / width, ny = (y - origin.y) / height;
    const color = nx >= 0 && ny >= 0 && nx <= 1 && ny <= 1 ? services().media.player.pickColor(nx, ny) : null;
    return color ? { x, y, color: color.slice(0, 7) } : null;
  };
  return (
    <div className={css.pickLayer} data-testid="color-pick" onPointerMove={(e) => setAt(read(e))} onPointerLeave={() => setAt(null)}
      onPointerDown={(e) => { const r = read(e); done(); if (r) pick.onPick(r.color); else pick.onCancel(); }}>
      {at && <span className={css.pickRing} style={{ left: at.x, top: at.y, borderColor: at.color }}><i>{at.color}</i></span>}
      {!at && <span className={css.pickHint}>点击画面取色，Esc 取消</span>}
    </div>
  );
}
