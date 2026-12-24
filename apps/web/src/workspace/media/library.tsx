import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { insertItems } from '@/app/insert.ts';
import { importFiles } from '@/app/import.ts';
import { editor } from '@/store';
import { Spinner, toast } from '@/ui';
import demo from '@/content/demo/media.json';
import { formatDuration } from '../lib/export-plan.ts';
import css from './media.module.css';

type Paint = (g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number) => void;
const solid = (color: string): Paint => (g, w, h) => { g.fillStyle = color; g.fillRect(0, 0, w, h); };
const linear = (angle: number, ...colors: string[]): Paint => (g, w, h) => {
  const a = (angle * Math.PI) / 180, r = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2, x = Math.cos(a) * r, y = Math.sin(a) * r, fill = g.createLinearGradient(w / 2 - x, h / 2 - y, w / 2 + x, h / 2 + y);
  colors.forEach((c, i) => fill.addColorStop(i / (colors.length - 1), c));
  g.fillStyle = fill; g.fillRect(0, 0, w, h);
};
/** 几团柔光叠在底色上 */
const glow = (base: string, ...spots: [number, number, number, string][]): Paint => (g, w, h) => {
  solid(base)(g, w, h);
  for (const [x, y, r, c] of spots) { const f = g.createRadialGradient(x * w, y * h, 0, x * w, y * h, r * Math.max(w, h)); f.addColorStop(0, c); f.addColorStop(1, `${c.slice(0, 7)}00`); g.fillStyle = f; g.fillRect(0, 0, w, h); }
};
const grid: Paint = (g, w, h) => { solid('#101722')(g, w, h); const s = Math.min(w, h) / 12; g.strokeStyle = 'rgba(120,170,220,0.22)'; g.lineWidth = Math.max(1, s / 50); g.beginPath(); for (let x = (w / 2) % s; x < w; x += s) { g.moveTo(x, 0); g.lineTo(x, h); } for (let y = (h / 2) % s; y < h; y += s) { g.moveTo(0, y); g.lineTo(w, y); } g.stroke(); };
const paper: Paint = (g, w, h) => { solid('#efe7d8')(g, w, h); const s = Math.min(w, h) / 40; g.fillStyle = 'rgba(120,100,70,0.16)'; for (let y = s / 2; y < h; y += s) for (let x = s / 2; x < w; x += s) { g.beginPath(); g.arc(x, y, s / 14, 0, 7); g.fill(); } };

const ITEMS: { name: string; group: string; paint: Paint | null }[] = [
  { group: '基础', name: '黑场', paint: solid('#000000') }, { group: '基础', name: '白场', paint: solid('#ffffff') }, { group: '基础', name: '透明', paint: null }, { group: '基础', name: '中灰', paint: solid('#808080') }, { group: '基础', name: '绿幕', paint: solid('#00b140') }, { group: '基础', name: '蓝幕', paint: solid('#0047bb') },
  { group: '渐变', name: '晨雾', paint: linear(60, '#dfe9f3', '#ffffff') }, { group: '渐变', name: '落日', paint: linear(90, '#2b1055', '#d53a5e', '#ffb56b') }, { group: '渐变', name: '海洋', paint: linear(70, '#0f2027', '#2c5364', '#4ca1af') }, { group: '渐变', name: '薄荷', paint: linear(45, '#0ba360', '#3cba92', '#c1f0d8') }, { group: '渐变', name: '蜜桃', paint: linear(45, '#ff9a9e', '#fecfef', '#ffe6c7') }, { group: '渐变', name: '紫夜', paint: linear(60, '#141e30', '#43306e', '#9450c9') },
  { group: '氛围', name: '极光', paint: glow('#07121c', [0.2, 0.3, 0.5, '#21d4a8c0'], [0.75, 0.25, 0.45, '#5b6cffc0'], [0.55, 0.9, 0.5, '#0b5f8ab0']) }, { group: '氛围', name: '暖光', paint: glow('#1c0f0a', [0.3, 0.4, 0.55, '#ff8a3dc8'], [0.8, 0.7, 0.4, '#ffd27a90']) }, { group: '氛围', name: '霓虹', paint: glow('#0b0618', [0.15, 0.8, 0.45, '#ff2f92c0'], [0.85, 0.2, 0.5, '#2f7bffc0']) }, { group: '氛围', name: '聚光', paint: glow('#0c0d10', [0.5, 0.42, 0.5, '#8d95a5b0']) }, { group: '氛围', name: '网格', paint: grid }, { group: '氛围', name: '纸张', paint: paper },
];
function Preview({ paint }: { paint: Paint | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { const g = ref.current!.getContext('2d')!; g.clearRect(0, 0, 128, 80); paint?.(g, 128, 80); }, [paint]);
  return <span className={css.thumbInner} data-kind={paint ? undefined : 'image'}><canvas ref={ref} width={128} height={80} /></span>;
}
/** 按当前画布尺寸生成图片并加到时间线；之后与普通图片素材完全一样 */
async function addGenerated(name: string, paint: Paint | null): Promise<void> {
  const { width, height } = editor.draft.canvas, canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d')!;
  paint?.(g, width, height);
  const file = new File([await canvas.convertToBlob({ type: 'image/png' })], `${name}.png`, { type: 'image/png' }), [assetId] = await importFiles([file]);
  if (assetId) insertItems([{ kind: 'asset', assetId }]); else toast.error('生成素材失败');
}
/** 示例短片用的空镜，可以直接拿来练手 */
function Footage() {
  const [busy, setBusy] = useState<string | null>(null), url = (id: string) => `${import.meta.env.BASE_URL}content/demo/${id}.mp4`;
  const add = async ({ id, name }: { id: string; name: string }) => {
    if (busy) return;
    setBusy(id);
    try {
      const response = await fetch(url(id));
      if (!response.ok) throw new Error('下载失败');
      const [assetId] = await importFiles([new File([await response.blob()], name, { type: 'video/mp4' })]);
      if (assetId) insertItems([{ kind: 'asset', assetId }]);
    } catch { toast.error('空镜下载失败，请检查网络后重试'); } finally { setBusy(null); }
  };
  return (
    <section><h3>空镜</h3>
      <div className={css.tiles} data-wide>{demo.clips.map((c) => { const name = c.name.replace(/\.mp4$/, ''); return (
        <div key={c.id} className={css.asset} role="button" tabIndex={0} aria-label={name} title={c.description} onDoubleClick={() => void add(c)} onKeyDown={(e) => { if (e.key === 'Enter') void add(c); }}>
          <div className={css.thumb}>
            <video className={css.footage} src={`${url(c.id)}#t=2`} preload="metadata" muted loop playsInline onPointerEnter={(e) => void e.currentTarget.play().catch(() => undefined)} onPointerLeave={(e) => e.currentTarget.pause()} />
            <span className={css.duration}>{formatDuration(c.durationMs)}</span>
            {busy === c.id ? <Spinner /> : <button type="button" className={css.add} aria-label={`添加${name}`} onClick={(e) => { e.stopPropagation(); void add(c); }} onDoubleClick={(e) => e.stopPropagation()}><Plus size={14} strokeWidth={2.6} /></button>}
          </div><p>{name}</p>
        </div>); })}</div>
    </section>
  );
}
/** 素材库：空镜、纯色、渐变和氛围背景，用作片头底、转场黑场或文字背景 */
export function Library() {
  const [busy, setBusy] = useState(false), add = async (item: (typeof ITEMS)[number]) => { if (busy) return; setBusy(true); try { await addGenerated(item.name, item.paint); } finally { setBusy(false); } };
  return (
    <div className={css.sections}>
      <Footage />
      {[...new Set(ITEMS.map((i) => i.group))].map((group) => (
        <section key={group}><h3>{group}</h3>
          <div className={css.tiles} data-wide>{ITEMS.filter((i) => i.group === group).map((i) => (
            <div key={i.name} className={css.asset} role="button" tabIndex={0} aria-label={i.name} onDoubleClick={() => void add(i)} onKeyDown={(e) => { if (e.key === 'Enter') void add(i); }}>
              <div className={css.thumb}><Preview paint={i.paint} /><button type="button" className={css.add} aria-label={`添加${i.name}`} onClick={(e) => { e.stopPropagation(); void add(i); }} onDoubleClick={(e) => e.stopPropagation()}><Plus size={14} strokeWidth={2.6} /></button></div><p>{i.name}</p>
            </div>))}</div>
        </section>
      ))}
    </div>
  );
}
