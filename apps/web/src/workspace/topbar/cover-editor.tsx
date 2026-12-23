import { AssetSchema, call, catalog, sequenceDuration, type CommandInput, type Draft, type TextClip } from '@opencut/core';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { captureCover, captureFrame, captureFrames } from '@/app/capture.ts';
import { importFiles, pickFiles } from '@/app/import.ts';
import { services } from '@/app/services.ts';
import { dispatch, editor, playbackStore, useEditor } from '@/store';
import { Button, ColorField, Dialog, Empty, Field, IconButton, Section, Segmented, Select, Slider, Spinner, TextArea, openDialog, toast } from '@/ui';
import { downloadBlob } from '../lib/download.ts';
import { AssetThumb } from '../media/asset-thumb.tsx';
import css from './topbar.module.css';

type CoverText = NonNullable<CommandInput<'set_cover'>['texts']>[number] & { key: number };
interface CoverState { source: { kind: 'frame'; timeMs: number } | { kind: 'asset'; assetId: string }; texts: CoverText[] }
let nextKey = 1;

export function openCoverEditor(): void {
  const { draft } = editor;
  if (!sequenceDuration(draft) && !Object.values(draft.assets).some((a) => a.type === 'image')) { toast.info('先在时间线上添加内容，再设置封面'); return; }
  services().media.player.pause();
  openDialog((close) => <CoverEditor close={close} />);
}
const coverCall = (s: CoverState) => call('set_cover', { ...(s.source.kind === 'frame' ? { timeMs: Math.round(s.source.timeMs) } : { assetId: s.source.assetId }), texts: s.texts.map(({ key: _key, ...t }) => t) });
/** 用命令试运行得到带封面的草稿，预览与最终结果走同一条渲染路径 */
const draftWith = (s: CoverState): Draft => { const r = editor.run([coverCall(s)], { dryRun: true }); return r.ok ? r.draft : editor.draft; };
function initial(draft: Draft): CoverState {
  const { cover } = draft;
  if (!cover) return { source: { kind: 'frame', timeMs: Math.min(playbackStore.getState().timeMs, Math.max(0, sequenceDuration(draft) - 1)) }, texts: [] };
  return { source: cover.source, texts: cover.overlays.filter((c): c is TextClip => c.type === 'text').map((c) => ({ key: nextKey++, content: c.text.content, style: c.text.style, x: c.transform.x, y: c.transform.y, scale: c.transform.scale, rotation: c.transform.rotation })) };
}

const BASE = 'cover_base', EMPTY_ASSET = AssetSchema.parse({ id: BASE, type: 'image', name: '', source: { kind: 'url', url: '' } });
/** 连续触发时只处理最新一次，卸载后丢弃结果 */
function useLatest<T, R>(work: (input: T) => Promise<R>, done: (result: R) => void): (input: T) => void {
  const job = useRef<{ busy: boolean; next: { input: T } | null; live: boolean; work: typeof work; done: typeof done }>({ busy: false, next: null, live: true, work, done });
  job.current.work = work; job.current.done = done;
  useEffect(() => { job.current.live = true; return () => { job.current.live = false; }; }, []);
  return (input) => {
    const j = job.current;
    j.next = { input };
    if (j.busy) return;
    j.busy = true;
    void (async () => { while (j.next && j.live) { const { input: now } = j.next; j.next = null; try { const r = await j.work(now); if (j.live) j.done(r); } catch (error) { console.warn('封面预览失败', error); } } j.busy = false; })();
  };
}

function CoverEditor({ close }: { close(): void }) {
  const draft = useEditor((s) => s.committed), total = sequenceDuration(draft), { canvas } = draft;
  const [state, setState] = useState(() => initial(draft)), [selected, setSelected] = useState<number | null>(null), [strip, setStrip] = useState<string[]>([]), [image, setImage] = useState<string | null>(null);
  const images = Object.values(draft.assets).filter((a) => a.type === 'image'), wide = canvas.width / canvas.height, view = { width: wide >= 1 ? 480 : Math.round(300 * wide), height: wide >= 1 ? Math.min(300, Math.round(480 / wide)) : 300 };
  // 底图与文字分开渲染：拖动文字时不必反复解码视频。底图包装成临时素材，仍由 captureCover 合成，与最终结果一致
  const [base, setBase] = useState<string | null>(null), sourceKey = JSON.stringify(state.source);
  const baseJob = useLatest(async (source: CoverState['source']) => {
    if (source.kind === 'asset') { const file = await services().files.get(draft.assets[source.assetId]!); return file; }
    return captureFrame(draft, { timeMs: Math.round(source.timeMs), height: 480, type: 'image/png' });
  }, (blob) => setBase(blob ? URL.createObjectURL(blob) : null));
  useEffect(() => baseJob(state.source), [sourceKey]);
  useEffect(() => () => { if (base) URL.revokeObjectURL(base); }, [base]);
  const composeJob = useLatest(async ({ url, texts }: { url: string; texts: CoverText[] }) => {
    const composed = draftWith({ source: { kind: 'frame', timeMs: 0 }, texts });
    return captureCover({ ...composed, assets: { ...composed.assets, [BASE]: { ...EMPTY_ASSET, source: { kind: 'url', url } } }, cover: { ...composed.cover!, source: { kind: 'asset', assetId: BASE } } }, 480);
  }, (blob) => { if (blob) setImage(URL.createObjectURL(blob)); });
  useEffect(() => { if (base) composeJob({ url: base, texts: state.texts }); }, [base, state.texts]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);
  useEffect(() => {
    if (!total) return undefined;
    let live = true; const urls: string[] = [];
    // 分两批取：先铺满大致画面，再补齐细节，长草稿不必等全部渲染完
    const n = 10, at = (i: number) => ((i + 0.5) * total) / n, even = [1, 3, 5, 7, 9];
    void (async () => {
      const coarse = (await captureFrames(draft, even.map(at), { height: 90 })).map((b) => URL.createObjectURL(b));
      urls.push(...coarse);
      if (!live) return;
      setStrip(Array.from({ length: n }, (_, i) => coarse[i >> 1]!));
      const fine = (await captureFrames(draft, even.map((i) => at(i - 1)), { height: 90 })).map((b) => URL.createObjectURL(b));
      urls.push(...fine);
      if (live) setStrip(Array.from({ length: n }, (_, i) => (i % 2 ? coarse : fine)[i >> 1]!));
    })().catch(() => undefined).finally(() => { if (!live) urls.forEach((u) => URL.revokeObjectURL(u)); });
    return () => { live = false; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, []);
  const active = state.texts.find((t) => t.key === selected) ?? null, patch = (p: Partial<CoverText>) => setState((s) => ({ ...s, texts: s.texts.map((t) => (t.key === selected ? { ...t, ...p } : t)) }));
  const addText = () => { const key = nextKey++; setState((s) => ({ ...s, texts: [...s.texts, { key, content: '封面标题', x: 0, y: s.texts.length ? 0.2 : 0, style: { fontSize: 14, bold: true, strokes: [{ color: '#000000', width: 0.08, opacity: 1 }] } }] })); setSelected(key); };
  const pickImage = async () => { const [id] = await importFiles(await pickFiles({ accept: 'image/*', multiple: false })); if (id) setState((s) => ({ ...s, source: { kind: 'asset', assetId: id } })); };
  const dragText = (e: React.PointerEvent) => {
    if (!active) return;
    const x = e.clientX, y = e.clientY, from = { x: active.x ?? 0, y: active.y ?? 0 }, near = (v: number) => (Math.abs(v) < 0.012 ? 0 : v);
    const move = (ev: PointerEvent) => patch({ x: near(from.x + (ev.clientX - x) / view.width), y: near(from.y + (ev.clientY - y) / view.height) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const save = () => { if (dispatch('set_cover', coverCall(state).params as CommandInput<'set_cover'>, { label: '设置封面' }).ok) { toast.success('封面已更新'); close(); } };
  const download = async () => { const blob = await captureCover(draftWith(state), canvas.height); if (blob) downloadBlob(blob, `${draft.name} 封面.jpg`); };
  const styles = catalog.list('textStyle');
  return (
    <Dialog title="设置封面" width={840} onClose={close} footer={<>{draft.cover && <Button variant="ghost" onClick={() => { dispatch('set_cover', { clear: true }, { label: '移除封面' }); close(); }}>恢复自动封面</Button>}<span style={{ flex: 1 }} /><Button onClick={() => void download()}>下载图片</Button><Button onClick={close}>取消</Button><Button variant="primary" onClick={save}>保存封面</Button></>}>
      <div className={css.coverEditor}>
        <div className={css.coverLeft}>
          <div className={css.coverStage}><div className={css.coverView} style={{ ...view, cursor: active ? 'move' : undefined }} onPointerDown={dragText} data-testid="cover-view">{image ? <img src={image} alt="封面预览" draggable={false} /> : <Spinner />}</div></div>
          <Segmented label="封面来源" value={state.source.kind} options={[{ value: 'frame', label: '视频帧' }, { value: 'asset', label: '图片' }]} onChange={(kind) => { if (kind === 'frame') setState((s) => ({ ...s, source: { kind: 'frame', timeMs: 0 } })); else if (images[0]) setState((s) => ({ ...s, source: { kind: 'asset', assetId: images[0]!.id } })); else void pickImage(); }} />
          {state.source.kind === 'frame' ? (
            total > 0 && <div className={css.strip}><div>{strip.map((u, i) => <img key={i} src={u} alt="" draggable={false} />)}</div><Slider label="封面时刻" value={state.source.timeMs} min={0} max={Math.max(1, total - 1)} step={1000 / canvas.fps} onPreview={(timeMs) => setState((s) => ({ ...s, source: { kind: 'frame', timeMs } }))} onCommit={(timeMs) => setState((s) => ({ ...s, source: { kind: 'frame', timeMs } }))} /></div>
          ) : (
            <div className={css.coverImages}><button type="button" aria-label="上传图片" onClick={() => void pickImage()}><ImagePlus size={18} strokeWidth={1.5} /></button>{images.map((a) => <button key={a.id} type="button" title={a.name} data-active={(state.source.kind === 'asset' && state.source.assetId === a.id) || undefined} onClick={() => setState((s) => ({ ...s, source: { kind: 'asset', assetId: a.id } }))}><AssetThumb asset={a} /></button>)}</div>
          )}
        </div>
        <div className={css.coverRight}>
          <div className={css.coverTexts}><Button block icon={Plus} onClick={addText}>添加文字</Button>{state.texts.map((t) => <div key={t.key} data-active={t.key === selected || undefined}><button type="button" onClick={() => setSelected(t.key)}>{t.content || '（空）'}</button><IconButton size="s" icon={Trash2} label="删除文字" onClick={() => { setState((s) => ({ ...s, texts: s.texts.filter((x) => x.key !== t.key) })); if (selected === t.key) setSelected(null); }} /></div>)}</div>
          {active ? (
            <Section title="文字">
              <TextArea aria-label="封面文字" value={active.content} onChange={(e) => patch({ content: e.target.value })} />
              <Field label="花字"><Select label="花字" value={active.presetId ?? active.style?.presetId ?? null} placeholder="无" options={[{ value: '', label: '无' }, ...styles.map((r) => ({ value: r.id, label: r.name }))]} onChange={(id) => patch(id ? { presetId: id, style: { fontSize: active.style?.fontSize ?? 14, ...(active.style?.fontId ? { fontId: active.style.fontId } : {}) } } : { presetId: undefined, style: { fontSize: active.style?.fontSize ?? 14, color: '#ffffff', bold: true, presetId: null } })} /></Field>
              <Field label="字体"><Select label="字体" value={active.style?.fontId ?? 'font_sans'} options={catalog.list('font').map((r) => ({ value: r.id, label: r.name }))} onChange={(fontId) => patch({ style: { ...active.style, fontId } })} /></Field>
              <Field label="字号"><Slider label="封面字号" value={active.style?.fontSize ?? 14} min={3} max={50} step={0.5} origin={14} onPreview={(fontSize) => patch({ style: { ...active.style, fontSize } })} onCommit={(fontSize) => patch({ style: { ...active.style, fontSize } })} /></Field>
              <Field label="颜色"><ColorField label="封面文字颜色" value={active.style?.color ?? '#ffffff'} onPreview={(color) => patch({ style: { ...active.style, color, gradient: null } })} onCommit={(color) => patch({ style: { ...active.style, color, gradient: null } })} /></Field>
              <p className={css.coverTip}>在左侧画面上拖动文字调整位置</p>
            </Section>
          ) : <Empty>给封面加个标题，更吸引点击</Empty>}
        </div>
      </div>
    </Dialog>
  );
}
