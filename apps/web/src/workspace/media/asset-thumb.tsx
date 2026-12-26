import { graphicRestMs, type Asset } from '@opencut/core';
import { AudioLines, Blend, CircleAlert, FileType2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { services } from '@/app/services.ts';
import css from './media.module.css';

const missing = new Map<string, Promise<boolean>>();
/** 素材文件是否丢失；同一来源只查一次，重新链接后来源改变会再查 */
export function useMissing(asset: Asset): boolean {
  const [lost, setLost] = useState(false), key = JSON.stringify(asset.source);
  useEffect(() => {
    if (asset.source.kind !== 'file') { setLost(false); return undefined; }
    let live = true;
    let check = missing.get(key);
    if (!check) { check = services().files.get(asset).then((f) => f === null); missing.set(key, check); void check.then((v) => { if (v) missing.delete(key); }); }
    void check.then((v) => { if (live) setLost(v); });
    // 用同一个文件重新链接时来源不变，由写入通知得知文件已回来
    const { source } = asset, off = services().files.onAdded?.((k) => { if (k === source.key) { missing.delete(key); if (live) setLost(false); } });
    return () => { live = false; off?.(); };
  }, [key]);
  return lost;
}

function drawWave(canvas: HTMLCanvasElement, peaks: Float32Array): void {
  const g = canvas.getContext('2d')!, { width: w, height: h } = canvas, bars = 34, step = w / bars;
  g.clearRect(0, 0, w, h);
  g.fillStyle = getComputedStyle(canvas).color;
  let top = 0.05;
  for (const v of peaks) top = Math.max(top, v);
  for (let i = 0; i < bars; i++) {
    let peak = 0;
    for (let k = Math.floor((i * peaks.length) / bars); k < Math.floor(((i + 1) * peaks.length) / bars); k++) peak = Math.max(peak, peaks[k]!);
    const height = Math.max(2, (peak / top) * h * 0.62);
    g.beginPath(); g.roundRect(i * step + step * 0.25, (h - height) / 2, step * 0.5, height, step * 0.25); g.fill();
  }
}

/** 素材缩略图。at 为 0..1 的素材位置，悬停浏览时传入 */
export function AssetThumb({ asset, at }: { asset: Asset; at?: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null), [state, setState] = useState<'loading' | 'ready' | 'none'>('loading'), lost = useMissing(asset);
  const picture = asset.type === 'video' || asset.type === 'image', request = useRef(0);
  // 动效的开头多半还是空的，取内容已经出齐的一刻
  const timeMs = at == null ? (asset.graphic ? graphicRestMs(asset.durationMs) : Math.min(1000, asset.durationMs / 3)) : Math.round((at * asset.durationMs) / 100) * 100;
  useEffect(() => {
    if (lost || (!picture && asset.type !== 'audio')) { setState('none'); return; }
    const id = ++request.current, canvas = ref.current!;
    if (asset.type === 'audio') { void services().media.getWaveform(asset).then((w) => { if (id !== request.current) return; if (w) { canvas.width = 272; canvas.height = 170; drawWave(canvas, w.peaks); } setState(w ? 'ready' : 'none'); }); return; }
    void services().media.getThumbnail(asset, Math.min(timeMs, Math.max(0, asset.durationMs - 50)), 160).then((image) => {
      if (id !== request.current) return;
      if (image) { canvas.width = image.width; canvas.height = image.height; canvas.getContext('2d')!.drawImage(image, 0, 0); }
      if (image || at == null) setState(image ? 'ready' : 'none');
    });
  }, [asset, timeMs, picture, lost]);
  const Icon = lost ? CircleAlert : asset.type === 'audio' ? AudioLines : asset.type === 'font' ? FileType2 : Blend;
  return (
    <span className={css.thumbInner} data-kind={asset.type} data-alpha={asset.hasAlpha || undefined} data-state={state}>
      <canvas ref={ref} style={{ display: state === 'ready' ? undefined : 'none' }} />
      {state === 'none' && <Icon size={22} strokeWidth={1.4} color={lost ? 'var(--danger)' : undefined} />}
    </span>
  );
}
