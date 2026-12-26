import { FPS_OPTIONS, clipEnd, sequenceDuration, type Draft } from '@opencut/core';
import { Check, Download, FileAudio, FileVideo, Film, FolderOpen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { captureCover } from '@/app/capture.ts';
import { services } from '@/app/services.ts';
import { AUDIO_FORMATS, MediaError, isAudioFormat, type ExportCapabilities, type AudioFormat, type ExportProgress, type ExportResult } from '@/contracts';
import { graphicStore, settleEdits, working } from '@/graphics/edits.ts';
import { editor, selectedClips } from '@/store';
import { Button, Dialog, Field, Input, NumberField, Segmented, Select, openDialog, toast } from '@/ui';
import { downloadBlob } from '../lib/download.ts';
import { CODECS_FOR, CODEC_LABELS, DEFAULT_EXPORT, RESOLUTIONS, estimateBytes, formatBytes, formatDuration, outputSize, planExport, videoBitrate, type BitrateTier, type ExportKind, type ExportPrefs } from '../lib/export-plan.ts';
import { prefsStore, usePrefs } from '../state.ts';
import css from './topbar.module.css';

const AUDIO_LABELS: Record<AudioFormat, string> = { m4a: 'm4a（AAC，体积小）', mp3: 'mp3（兼容性最好）', wav: 'wav（无损，体积大）' };
const PHASES: Record<ExportProgress['phase'], string> = { prepare: '正在准备素材', audio: '正在处理声音', video: '正在渲染画面', finalize: '正在写入文件' };
type Stage = { kind: 'setup' } | { kind: 'waiting' } | { kind: 'running'; progress: ExportProgress; startedAt: number } | { kind: 'done'; result: ExportResult; url: string; tookMs: number };
let open = false;

export function openExport(): void {
  if (open) return;
  if (!sequenceDuration(editor.draft)) { toast.info('时间线上还没有内容'); return; }
  open = true;
  services().media.player.pause();
  openDialog((close) => <ExportDialog close={() => { open = false; close(); }} />);
}
/** 时间线上用到、但本机已找不到文件的素材 */
async function lostAssets(draft: Draft): Promise<string[]> {
  const used = new Set([draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)].flat().flatMap((t) => t.clips).flatMap((c) => ('assetId' in c ? [c.assetId] : []))), { files } = services();
  const found = await Promise.all([...used].map(async (id) => { const a = draft.assets[id]; return a?.source.kind === 'file' && !(await files.get(a).catch(() => null)) ? a.name : null; }));
  return found.filter((name) => name !== null);
}
type SaveHandle = { createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>; name: string };
type SavePicker = (o: { suggestedName: string }) => Promise<SaveHandle>;

function Ring({ value }: { value: number }) {
  const r = 34, c = 2 * Math.PI * r;
  return <svg className={css.ring} viewBox="0 0 80 80"><circle cx="40" cy="40" r={r} /><circle cx="40" cy="40" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - value)} data-bar /></svg>;
}
function ExportDialog({ close }: { close(): void }) {
  // 导出以打开对话框时的草稿为准，期间的改动不影响成片；只有正在更新的动效画完后换成新的画面
  const [draft, setDraft] = useState(() => editor.draft), total = sequenceDuration(draft), { canvas } = draft;
  const selection = useMemo(() => { const c = selectedClips(); return c.length ? { startMs: Math.min(...c.map((x) => x.startMs)), endMs: Math.max(...c.map(clipEnd)) } : null; }, []);
  const saved = usePrefs((s) => s.exportPrefs), prefs = { ...DEFAULT_EXPORT, ...saved }, set = (patch: Partial<ExportPrefs>) => prefsStore.setState({ exportPrefs: { ...prefs, ...patch } });
  const [name, setName] = useState(draft.name), [caps, setCaps] = useState<ExportCapabilities | null>(null), [part, setPart] = useState<'all' | 'selection'>('all');
  const [lost, setLost] = useState<string[]>([]);
  useEffect(() => { void lostAssets(draft).then(setLost); }, [draft]);
  const [cover, setCover] = useState<string | null>(null), [stage, setStage] = useState<Stage>({ kind: 'setup' }), abort = useRef<AbortController>(null), title = useRef(document.title);
  useEffect(() => { void services().media.exporter.getCapabilities().then(setCaps); void captureCover(draft, 360).then((b) => { if (b) setCover(URL.createObjectURL(b)); }, () => undefined); }, [draft]);
  useEffect(() => () => { if (cover) URL.revokeObjectURL(cover); }, [cover]);
  const url = stage.kind === 'done' ? stage.url : null;
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => { const original = title.current; return () => { abort.current?.abort(); document.title = original; }; }, []);
  const running = stage.kind === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const range = part === 'selection' && selection ? selection : undefined, durationMs = range ? range.endMs - range.startMs : total;
  const options = planExport(prefs, canvas, name.trim() || draft.name, caps, range), size = estimateBytes(options, durationMs);
  const edits = Object.values(graphicStore((s) => s.edits)), updating = edits.filter(working).length, stuck = edits.length - updating, waited = useRef(updating > 0);
  useEffect(() => { if (updating) waited.current = true; else if (waited.current) { waited.current = false; setDraft(editor.draft); } }, [updating]);
  const run = async (draft: Draft) => {
    const control = (abort.current = new AbortController()), startedAt = performance.now(), original = title.current;
    setStage({ kind: 'running', startedAt, progress: { phase: 'prepare', ratio: 0, etaMs: null } });
    try {
      const result = await services().media.exporter.run(draft, options, { signal: control.signal, onProgress: (progress) => { if (control.signal.aborted) return; document.title = `${Math.floor(progress.ratio * 100)}% 导出中`; setStage({ kind: 'running', startedAt, progress }); } });
      if (control.signal.aborted) return;
      downloadBlob(result.blob, result.fileName);
      setStage({ kind: 'done', result, url: URL.createObjectURL(result.blob), tookMs: performance.now() - startedAt });
    } catch (error) {
      setStage({ kind: 'setup' });
      if (control.signal.aborted) return;
      if (!(error instanceof MediaError)) console.error(error);
      toast.error(error instanceof MediaError ? error.message : '导出失败，请重试');
    } finally { document.title = original; }
  };
  /** 等动效的新画面都画好再导出。有的没更新成功时停下来，让用户决定 */
  const runUpdated = async () => {
    const control = (abort.current = new AbortController());
    setStage({ kind: 'waiting' });
    try { await settleEdits(control.signal); } catch { return; }
    if (Object.keys(graphicStore.getState().edits).length) { setStage({ kind: 'setup' }); return; }
    setDraft(editor.draft);
    await run(editor.draft);
  };
  const cancel = () => { abort.current?.abort(); setStage({ kind: 'setup' }); toast.info('已取消导出'); };
  const saveAs = async (result: ExportResult) => {
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    if (!picker) { downloadBlob(result.blob, result.fileName); return; }
    try { const handle = await picker({ suggestedName: result.fileName }), out = await handle.createWritable(); await out.write(result.blob); await out.close(); toast.success(`已保存 ${handle.name}`); } catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) toast.error('保存失败'); }
  };

  if (stage.kind === 'done') {
    const { result } = stage, video = result.mimeType.startsWith('video');
    return (
      <Dialog title="导出完成" width={620} onClose={close} footer={<><Button icon={FolderOpen} onClick={() => void saveAs(result)}>另存为…</Button><Button variant="primary" onClick={close}>完成</Button></>}>
        <div className={css.done}>
          {video ? <video src={stage.url} controls data-testid="export-result" {...(cover ? { poster: cover } : {})} /> : result.mimeType.startsWith('image') ? <img src={stage.url} alt="导出的动图" /> : <div className={css.audioDone}><FileAudio size={40} strokeWidth={1.2} /><audio src={stage.url} controls /></div>}
          <div className={css.doneInfo}><Check size={16} strokeWidth={3} /><b>{result.fileName}</b><span>已保存到浏览器的下载文件夹</span></div>
          <p>{[formatBytes(result.blob.size), formatDuration(result.durationMs), ...(result.videoCodec ? [`${options.width}×${options.height}`, `${options.fps} 帧/秒`] : []), result.videoCodec, result.audioCodec, `用时 ${formatDuration(stage.tookMs)}`].filter(Boolean).join(' · ')}</p>
          {result.warning && <p className={css.warn}>{result.warning}</p>}
        </div>
      </Dialog>
    );
  }
  if (stage.kind === 'waiting') {
    const now = edits.find((e) => e.stage === 'rendering');
    return (
      <Dialog title="等动效更新完" width={480} dismissible={false} onClose={() => undefined} footer={<Button onClick={() => { abort.current?.abort(); setStage({ kind: 'setup' }); }}>先不导出</Button>}>
        <div className={css.running}>
          <div className={css.runCover}>{cover && <img src={cover} alt="" />}<Ring value={now?.ratio ?? 0} /><b>{Math.floor((now?.ratio ?? 0) * 100)}<small>%</small></b></div>
          <div>{`还有 ${updating} 段动效在更新${now?.etaMs ? `，约剩 ${formatDuration(now.etaMs)}` : ''}`}</div>
          <p>更新完会自动开始导出，请保持此页面打开。</p>
        </div>
      </Dialog>
    );
  }
  if (stage.kind === 'running') {
    const { progress } = stage;
    return (
      <Dialog title="正在导出" width={480} dismissible={false} onClose={() => undefined} footer={<Button onClick={cancel}>取消导出</Button>}>
        <div className={css.running}>
          <div className={css.runCover}>{cover && <img src={cover} alt="" />}<Ring value={progress.ratio} /><b data-testid="export-progress">{Math.floor(progress.ratio * 100)}<small>%</small></b></div>
          <div>{PHASES[progress.phase]}{progress.etaMs !== null && progress.etaMs > 500 ? `，约剩 ${formatDuration(progress.etaMs)}` : ''}</div>
          <p>导出在本机完成，请保持此页面打开。</p>
        </div>
      </Dialog>
    );
  }
  const shortSide = Math.min(canvas.width, canvas.height), max = caps?.maxHeight ?? 2160;
  const sizes = [{ value: '0', label: `与画布相同（${canvas.width}×${canvas.height}）` }, ...RESOLUTIONS.filter((r) => r.value !== shortSide && r.value <= max).map((r) => { const s = outputSize(canvas, r.value); return { value: String(r.value), label: `${r.label}（${s.width}×${s.height}）` }; })];
  const kinds = [{ value: 'video' as ExportKind, label: '视频' }, ...(!caps || caps.formats.includes('gif') ? [{ value: 'gif' as ExportKind, label: 'GIF' }] : []), ...(!caps || caps.formats.some(isAudioFormat) ? [{ value: 'audio' as ExportKind, label: '仅音频' }] : [])];
  const kind = kinds.some((k) => k.value === prefs.kind) ? prefs.kind : 'video', formats = (['mp4', 'webm'] as const).filter((f) => !caps || caps.formats.includes(f)), audioFormats = AUDIO_FORMATS.filter((f) => !caps || caps.formats.includes(f)), audio = kind === 'audio';
  const codecs = CODECS_FOR[options.format === 'webm' ? 'webm' : 'mp4'].filter((c) => !caps || caps.videoCodecs.includes(c)), mbps = (tier: Exclude<BitrateTier, 'custom'>) => `${(videoBitrate(options, options.fps, options.videoCodec, tier) / 1e6).toFixed(1)} Mbps`;
  return (
    <Dialog title="导出" width={720} onClose={close} footer={<><span className={css.summary}>{prefs.kind === 'audio' ? <FileAudio size={14} /> : <FileVideo size={14} />}{formatDuration(durationMs)}<i />约 {formatBytes(size)}</span>{updating > 0 ? <><Button disabled={!caps} onClick={() => void run(draft)}>用现在的画面导出</Button><Button variant="primary" icon={Download} disabled={!caps} onClick={() => void runUpdated()}>更新完自动导出</Button></> : <><Button onClick={close}>取消</Button><Button variant="primary" icon={Download} disabled={!caps} onClick={() => void run(draft)}>导出</Button></>}</>}>
      <div className={css.export}>
        <div className={css.exportCover}>{cover ? <img src={cover} alt="封面" /> : <Film size={28} strokeWidth={1.2} />}</div>
        <div className={css.exportForm}>
          {lost.length > 0 && <p className={css.warn} role="alert">{`有 ${lost.length} 个素材的文件找不到了，导出后对应位置会是空白：${lost.slice(0, 3).join('、')}${lost.length > 3 ? ' 等' : ''}。可在媒体面板重新链接后再导出`}</p>}
          {updating > 0 && <p className={css.warn} role="alert">{`${updating} 段动效还在更新，现在导出用的是改动前的画面`}</p>}
          {stuck > 0 && <p className={css.warn} role="alert">{`${stuck} 段动效的改动没有生效，成片会用改动前的画面。选中它可以在右侧重试或放弃改动`}</p>}
          <Segmented label="导出类型" value={kind} options={kinds} onChange={(v) => set({ kind: v })} />
          <Field label="标题"><Input aria-label="导出文件名" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          {selection && <Field label="范围"><Segmented label="导出范围" value={part} options={[{ value: 'all', label: '全部' }, { value: 'selection', label: '所选片段' }]} onChange={(v) => setPart(v)} /></Field>}
          {kind === 'video' && (
            <>
              <Field label="分辨率"><Select label="导出分辨率" value={sizes.some((s) => s.value === String(prefs.shortSide)) ? String(prefs.shortSide) : '0'} options={sizes} onChange={(v) => set({ shortSide: Number(v) })} /></Field>
              <Field label="码率">
                <Select label="码率" value={prefs.tier} options={[{ value: 'low', label: `更小（${mbps('low')}）` }, { value: 'recommended', label: `推荐（${mbps('recommended')}）` }, { value: 'high', label: `更高（${mbps('high')}）` }, { value: 'custom', label: '自定义' }]} onChange={(tier) => set({ tier: tier as BitrateTier })} />
                {prefs.tier === 'custom' && <><NumberField label="自定义码率" value={prefs.customMbps} min={0.2} max={200} step={0.5} digits={1} width={70} onCommit={(customMbps) => set({ customMbps })} /><span className={css.unit}>Mbps</span></>}
              </Field>
              <Field label="编码"><Select label="编码" value={options.videoCodec} options={codecs.map((value) => ({ value, label: CODEC_LABELS[value] }))} onChange={(codec) => set({ codec })} /></Field>
              <Field label="格式"><Select label="格式" value={options.format as 'mp4'} options={formats.map((value) => ({ value, label: value }))} onChange={(format) => set({ format })} /></Field>
              <Field label="帧率"><Select label="导出帧率" value={String(prefs.fps)} options={[{ value: '0', label: `与草稿相同（${canvas.fps}）` }, ...FPS_OPTIONS.filter((f) => f !== canvas.fps).map((f) => ({ value: String(f), label: `${f} 帧/秒` }))]} onChange={(v) => set({ fps: Number(v) })} /></Field>
            </>
          )}
          {kind === 'gif' && (
            <>
              <Field label="尺寸"><Select label="动图尺寸" value={String(prefs.gifShortSide)} options={[240, 360, 480, 720].map((v) => { const s = outputSize(canvas, v); return { value: String(v), label: `${s.width}×${s.height}` }; })} onChange={(v) => set({ gifShortSide: Number(v) })} /></Field>
              <Field label="帧率"><Select label="动图帧率" value={String(prefs.gifFps)} options={[8, 10, 15, 20, 25].map((v) => ({ value: String(v), label: `${v} 帧/秒` }))} onChange={(v) => set({ gifFps: Number(v) })} /></Field>
              {durationMs > 15_000 && <p className={css.warn}>GIF 适合十几秒以内的片段，较长的内容文件会很大。</p>}
            </>
          )}
          {audio && <Field label="格式"><Select label="音频格式" value={options.format as AudioFormat} options={audioFormats.map((value) => ({ value, label: AUDIO_LABELS[value] }))} onChange={(audioFormat) => set({ audioFormat })} /></Field>}
          {(kind === 'video' || (audio && options.format !== 'wav')) && <Field label="音质"><Select label="音质" value={String(prefs.audioKbps)} options={[128, 192, 256, 320].map((v) => ({ value: String(v), label: `${v} kbps` }))} onChange={(v) => set({ audioKbps: Number(v) })} /></Field>}
          {audio && <Field label="采样率"><Select label="采样率" value={String(prefs.sampleRate)} options={[{ value: '48000', label: '48 kHz（视频常用）' }, { value: '44100', label: '44.1 kHz（音乐常用）' }]} onChange={(v) => set({ sampleRate: Number(v) as 44100 })} /></Field>}
          {audio && <Field label="声道"><Segmented label="声道" value={String(prefs.channels)} options={[{ value: '2', label: '立体声' }, { value: '1', label: '单声道' }]} onChange={(v) => set({ channels: Number(v) as 1 })} /></Field>}
          {kind === 'video' && options.format === 'mp4' && caps?.audioCodecs.mp4 === 'opus' && <p className={css.warn}>这个浏览器不能编码 AAC，MP4 的声音会用 Opus，部分播放器里可能没有声音。换到 Windows 或 Mac 的 Chrome 里导出可避免。</p>}
        </div>
      </div>
    </Dialog>
  );
}
