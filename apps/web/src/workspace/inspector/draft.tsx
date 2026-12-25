import { FPS_OPTIONS, call, canvasSizeForAspect, sequenceDuration, type Asset } from '@opencut/core';
import { ImageIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { captureCover } from '@/app/capture.ts';
import { dispatch, dispatchAll, useEditor } from '@/store';
import { Input, Section, Select, Switch, Spinner } from '@/ui';
import { RESOLUTIONS, formatBytes, formatDuration } from '../lib/export-plan.ts';
import { RATIO_HINTS, RATIO_LABELS, RATIO_LIST, applyRatio } from '../lib/ratios.tsx';
import { openCoverEditor } from '../topbar/cover-editor.tsx';
import { AssetThumb, useMissing } from '../media/asset-thumb.tsx';
import { BackgroundEditor } from './visual.tsx';
import { Row } from './rows.tsx';
import css from './inspector.module.css';

/** 封面预览：草稿停止变化片刻后重画 */
export function useCover(height: number, delay = 700): { url: string | null; busy: boolean } {
  const draft = useEditor((s) => s.committed), [state, setState] = useState<{ url: string | null; busy: boolean }>({ url: null, busy: true });
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => { void captureCover(draft, height).catch(() => null).then((blob) => { if (live) setState({ url: blob ? URL.createObjectURL(blob) : null, busy: false }); }); }, delay);
    return () => { live = false; clearTimeout(timer); };
  }, [draft, height, delay]);
  useEffect(() => () => { if (state.url) URL.revokeObjectURL(state.url); }, [state.url]);
  return state;
}

/** 未选中任何内容时：草稿参数 */
export function DraftInspector() {
  const draft = useEditor((s) => s.draft), { canvas, settings } = draft, cover = useCover(240);
  const short = Math.min(canvas.width, canvas.height), clips = draft.tracks.reduce((n, t) => n + t.clips.length, 0);
  const setBackground = (background: typeof canvas.background | null) => dispatch('set_background', { background }, { label: '默认背景' });
  const resolutions = RESOLUTIONS.filter((r) => r.value >= 720).map((r) => ({ value: String(r.value), label: r.label }));
  return (
    <>
      <Section title="草稿参数">
        <button type="button" className={css.cover} onClick={() => openCoverEditor()} aria-label="设置封面">{cover.url ? <img src={cover.url} alt="封面" /> : cover.busy ? <Spinner /> : <ImageIcon size={24} strokeWidth={1.3} />}<em>设置封面</em></button>
        <Row label="草稿名称"><Input key={draft.name} aria-label="草稿名" defaultValue={draft.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== draft.name) dispatch('rename_project', { name: v }); else e.target.value = draft.name; }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></Row>
        <Row label="画布比例"><Select label="比例" value={canvas.ratio} options={RATIO_LIST.map((value) => ({ value, label: RATIO_HINTS[value] ? `${RATIO_LABELS[value]}（${RATIO_HINTS[value]}）` : RATIO_LABELS[value] }))} onChange={(v) => void applyRatio(v)} /></Row>
        <Row label="分辨率"><Select label="分辨率" value={resolutions.some((r) => Number(r.value) === short) ? String(short) : null} placeholder={`${canvas.width}×${canvas.height}`} options={resolutions} onChange={(v) => dispatch('set_canvas', { ratio: canvas.ratio, ...canvasSizeForAspect(canvas.width / canvas.height, Number(v)) }, { label: '修改分辨率' })} /></Row>
        <Row label="帧率"><Select label="帧率" value={String(canvas.fps)} placeholder={`${canvas.fps} 帧/秒`} options={FPS_OPTIONS.map((f) => ({ value: String(f), label: `${f} 帧/秒` }))} onChange={(v) => dispatch('set_canvas', { fps: Number(v) }, { label: '修改帧率' })} /></Row>
        <dl className={css.facts} style={{ margin: 0 }}>
          <div><dt>画布尺寸</dt><dd>{canvas.width} × {canvas.height}</dd></div>
          <div><dt>总时长</dt><dd>{formatDuration(sequenceDuration(draft))}</dd></div>
          <div><dt>内容</dt><dd>{draft.tracks.length} 条轨道，{clips} 个片段</dd></div>
          <div><dt>创建时间</dt><dd>{new Date(draft.createdAtMs).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
        </dl>
      </Section>
      <Section title="默认背景" defaultOpen={false}><BackgroundEditor value={canvas.background} build={(background) => [call('set_background', { background })]} onChange={setBackground} /></Section>
      <Section title="剪辑习惯">
        <Row label="主轨磁吸" title="主轨片段始终首尾相接"><span className={css.note}>片段首尾自动相接</span><span className={css.spacer} /><Switch label="主轨磁吸" checked={settings.mainMagnetic} onChange={(mainMagnetic) => dispatch('set_settings', { mainMagnetic }, { label: mainMagnetic ? '开启主轨磁吸' : '关闭主轨磁吸' })} /></Row>
        <Row label="联动" title="移动主轨片段时，其上的文字、贴纸等一起移动"><span className={css.note}>文字贴纸跟随主轨</span><span className={css.spacer} /><Switch label="联动" checked={settings.linkage} onChange={(linkage) => dispatch('set_settings', { linkage }, { label: linkage ? '开启联动' : '关闭联动' })} /></Row>
      </Section>
    </>
  );
}

const TYPE_NAMES: Record<Asset['type'], string> = { video: '视频', image: '图片', audio: '音频', lut: 'LUT', font: '字体' };
/** 监看素材时：素材信息 */
export function AssetInspector({ asset }: { asset: Asset }) {
  const lost = useMissing(asset), used = useEditor((s) => s.draft.tracks.reduce((n, t) => n + t.clips.filter((c) => 'assetId' in c && c.assetId === asset.id).length, 0)), notes = asset.analysis;
  const facts: [string, string | null][] = [
    ['类型', asset.graphic ? '动效' : TYPE_NAMES[asset.type]], ['时长', asset.durationMs ? formatDuration(asset.durationMs) : null], ['尺寸', asset.width ? `${asset.width} × ${asset.height}` : null], ['帧率', asset.fps ? `${Math.round(asset.fps * 100) / 100} 帧/秒` : null],
    ['声音', asset.type === 'video' ? (asset.hasAudio ? '有' : '无') : null], ['编码', asset.codec || null], ['大小', asset.sizeBytes ? formatBytes(asset.sizeBytes) : null], ['文件夹', asset.folder || null], ['使用次数', `${used} 次`],
    ['状态', lost ? '文件丢失，请重新链接' : null], ['内容描述', notes?.description ?? null], ['标签', notes?.tags?.join('、') ?? null], ['节奏', notes?.bpm ? `${Math.round(notes.bpm)} BPM` : null],
  ];
  return (
    <Section title="素材信息">
      <span className={css.cover} style={{ pointerEvents: 'none' }}><AssetThumb asset={asset} /></span>
      <Row label="名称"><Input key={asset.name} aria-label="素材名称" defaultValue={asset.name} onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== asset.name) dispatchAll([call('update_asset', { assetId: asset.id, name })], { label: '重命名素材' }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></Row>
      <dl className={css.facts} style={{ margin: 0 }}>{facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd title={v!}>{v}</dd></div>)}</dl>
    </Section>
  );
}
