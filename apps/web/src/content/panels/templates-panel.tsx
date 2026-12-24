import { type Asset } from '@opencut/core';
import { ImagePlus, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { importFiles, pickFiles } from '@/app/import.ts';
import { services } from '@/app/services.ts';
import { useEditor } from '@/store';
import { Button, Dialog, Empty, SearchInput, Spinner, openDialog, toast } from '@/ui';
import { audioOf, audioUrl } from '../audio/library.ts';
import { stopPreview, togglePreview, previewStore } from '../audio/preview.ts';
import { applyProjectTemplate } from '../projects/apply.ts';
import { templateDurationMs, templateSize } from '../projects/build.ts';
import { drawPoster } from '../projects/poster.ts';
import { drawPlaceholder } from '../projects/placeholder.ts';
import { projectTemplates, type ProjectTemplate } from '../projects/templates.ts';
import css from './content.module.css';
import { enqueue } from './thumb.ts';

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`;
export function Poster({ template, height }: { template: ProjectTemplate; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null), size = templateSize(template), k = Math.min(height / size.height, (height * 1.9) / size.width), ratio = 2;
  useEffect(() => {
    const canvas = ref.current!, observer = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { observer.disconnect(); enqueue(() => drawPoster(canvas, template)); } });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [template]);
  return <canvas ref={ref} width={Math.round(size.width * k * ratio)} height={Math.round(size.height * k * ratio)} />;
}

/** 成片模板：点开后按槽位放素材，一键生成可继续编辑的时间线 */
export function TemplatesPanel() {
  const [text, setText] = useState(''), q = text.trim().toLowerCase();
  const list = projectTemplates.filter((t) => !q || [t.name, t.category, t.description, t.ratio, ...t.tags].some((s) => s.toLowerCase().includes(q)));
  return (
    <div className={css.panel}>
      <div className={css.head} style={{ paddingTop: 10, paddingBottom: 0 }}><SearchInput value={text} onChange={setText} placeholder="搜索模板：旅行、卡点、竖屏" /></div>
      {list.length ? <div className={css.templates}>{list.map((t) => (
        <button key={t.id} type="button" className={css.template} data-template={t.id} title={t.description} onClick={() => openTemplate(t)}>
          <div className={css.templateCover}><Poster template={t} height={168} /><span className={css.badge}>{clock(templateDurationMs(t))}</span></div>
          <b>{t.name}</b><small>{t.ratio} · {t.slots.length} 个素材 · {t.category}</small>
        </button>
      ))}</div> : <Empty>没有找到相关模板</Empty>}
    </div>
  );
}
export const openTemplate = (t: ProjectTemplate): void => { openDialog((close) => <ApplyDialog template={t} onClose={close} />); };

function AssetThumb({ asset }: { asset: Asset }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    const at = asset.type === 'video' ? Math.min(1000, asset.durationMs / 3) : 0;
    void services().media.getThumbnail(asset, at, 160).then((image) => { const c = ref.current; if (!alive || !c || !image) return; const s = Math.max(160 / image.width, 160 / image.height); c.getContext('2d')!.drawImage(image, (160 - image.width * s) / 2, (160 - image.height * s) / 2, image.width * s, image.height * s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [asset]);
  return <canvas ref={ref} width={160} height={160} />;
}
function PlaceholderThumb({ template, index }: { template: ProjectTemplate; index: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { drawPlaceholder(ref.current!.getContext('2d')!, 160, 160, template, index, false); }, [template, index]);
  return <canvas ref={ref} width={160} height={160} />;
}
function ApplyDialog({ template: t, onClose }: { template: ProjectTemplate; onClose(): void }) {
  const assets = useEditor((s) => s.draft.assets), media = useMemo(() => Object.values(assets).filter((a) => (a.type === 'video' || a.type === 'image') && a.folder !== '模板占位').sort((a, b) => b.addedAtMs - a.addedAtMs), [assets]);
  const occupied = useEditor((s) => s.draft.tracks.some((x) => x.clips.length > 0));
  const [picked, setPicked] = useState<(string | null)[]>(() => t.slots.map(() => null)), [active, setActive] = useState(0), [busy, setBusy] = useState<'import' | 'apply' | null>(null);
  const music = audioOf(t.music)!, url = audioUrl(t.music), playing = previewStore((s) => s.url === url);
  useEffect(() => stopPreview, []);
  /** 从当前槽位起依次填入，跳过已填的 */
  const fill = (ids: readonly string[]) => setPicked((old) => {
    const next = [...old]; let at = active;
    for (const id of ids) { const free = next[at] && ids.length > 1 ? next.findIndex((x, i) => i >= at && !x) : at; if (free < 0 || free >= next.length) break; next[free] = id; at = free + 1; }
    const empty = next.findIndex((x) => !x); setActive(empty < 0 ? Math.min(at, next.length - 1) : empty);
    return next;
  });
  const add = async () => { const files = await pickFiles({ accept: 'video/*,image/*', multiple: true }); if (!files.length) return; setBusy('import'); try { fill(await importFiles(files)); } finally { setBusy(null); } };
  const apply = async (fresh: boolean) => { setBusy('apply'); stopPreview(); try { if (await applyProjectTemplate(t, picked, { fresh })) onClose(); } catch (error) { console.error(error); toast.error('模板套用失败，请重试'); } finally { setBusy(null); } };
  const count = picked.filter(Boolean).length;
  return (
    <Dialog title={`套用模板 · ${t.name}`} width={800} onClose={onClose} dismissible={busy !== 'apply'} footer={<><span className={css.hint} style={{ flex: 1 }}>{count < t.slots.length ? '没有选素材的位置先用占位图，之后可在时间线上替换素材' : '素材已选齐'}</span>{occupied && <Button disabled={busy !== null} onClick={() => void apply(true)}>新建草稿套用</Button>}<Button variant="primary" disabled={busy !== null} onClick={() => void apply(false)}>{busy === 'apply' ? '正在生成…' : occupied ? '接在当前片尾' : '套用模板'}</Button></>}>
      <div className={css.apply}>
        <div className={css.applySide}>
          <div className={css.templateCover}><Poster template={t} height={250} /></div>
          <p className={css.hint}>{t.description}</p>
          <div className={css.meta}><span>{t.ratio}</span><span>{clock(templateDurationMs(t))}</span><span>{music.bpm} BPM</span></div>
          <Button size="s" onClick={() => togglePreview(url, () => toast.error('试听失败，请重试'))}>{playing ? '停止试听' : `试听配乐「${music.name}」`}</Button>
        </div>
        <div>
          <div className={css.slotsHead}><span>素材 {count}/{t.slots.length}</span><Button size="s" icon={Upload} disabled={busy !== null} onClick={() => void add()}>{busy === 'import' ? '导入中…' : '导入素材'}</Button></div>
          <div className={css.slots}>{t.slots.map((s, i) => { const asset = picked[i] ? assets[picked[i]!] : undefined; return (
            <div key={i} className={css.slot} data-active={i === active || undefined} data-slot={i}>
              <button type="button" className={css.slotThumb} aria-label={`素材位 ${i + 1} ${s.label}`} aria-pressed={i === active} onClick={() => setActive(i)}>{asset ? <AssetThumb asset={asset} /> : <PlaceholderThumb template={t} index={i} />}<span className={css.badge}>{((s.beats * 60) / music.bpm!).toFixed(1)}s</span></button>
              {asset && <IconRemove onClick={() => { setPicked((p) => p.map((x, k) => (k === i ? null : x))); setActive(i); }} />}
              <small>{s.label}</small>
            </div>); })}</div>
          {media.length > 0 ? <div className={css.library} aria-label="草稿素材">{media.map((a) => <button key={a.id} type="button" title={a.name} aria-label={`放入${a.name}`} onClick={() => fill([a.id])}><AssetThumb asset={a} /></button>)}</div>
            : <p className={css.hint} style={{ marginTop: 14, display: 'flex', gap: 6, alignItems: 'center' }}>{busy === 'import' ? <Spinner /> : <ImagePlus size={14} />}导入照片或视频后会从第一个位置起依次填入</p>}
        </div>
      </div>
    </Dialog>
  );
}
const IconRemove = ({ onClick }: { onClick(): void }) => <button type="button" className={css.slotRemove} aria-label="移除素材" onClick={onClick}><X size={11} /></button>;
