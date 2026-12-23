import { CropSchema, RATIO_VALUES, call, clipToSourceTime, evaluateClip, findClip, isPictureClip, isTimedClip, type Asset, type Crop, type PictureClip, type Size } from '@opencut/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { captureFrame } from '@/app/capture.ts';
import { services } from '@/app/services.ts';
import { dispatchAll, editorStore, playbackStore } from '@/store';
import { Button, Dialog, NumberField, Slider, Spinner, openDialog, toast } from '@/ui';
import { cropFromFrame, fitFrame, frameForAspect, frameFromCrop, moveFrame, resizeFrame, type Frame } from '../lib/crop.ts';
import { RatioIcon } from '../lib/ratios.tsx';
import { contentSize } from './canvas-items.ts';
import { resizeCursor } from './overlay.tsx';
import { timeWithin } from './actions.ts';
import css from './crop.module.css';

const VIEW = { width: 720, height: 420 };
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '2.35:1', '1.85:1'] as const;
const HANDLES: [-1 | 0 | 1, -1 | 0 | 1][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** 取未裁剪的原始画面：素材直接取帧，复合片段渲染其内部时间线 */
async function sourceImage(clip: PictureClip, asset: Asset | undefined, sourceMs: number): Promise<ImageBitmap | null> {
  const { media } = services();
  if (clip.type === 'compound') return createImageBitmap(await captureFrame(editorStore.getState().draft, { sequenceId: clip.compoundId, timeMs: Math.max(0, Math.round(sourceMs)), height: 480 }));
  return asset ? media.getThumbnail(asset, sourceMs, 480) : null;
}
export function openCrop(clipId: string): void {
  const { draft } = editorStore.getState(), clip = findClip(draft, clipId)?.clip;
  if (!clip || !isPictureClip(clip)) { toast.info('请选择视频或图片片段'); return; }
  services().media.player.pause();
  openDialog((close) => <CropDialog clip={clip} asset={'assetId' in clip ? draft.assets[clip.assetId] : undefined} source={contentSize(draft, clip)} close={close} />);
}
function CropDialog({ clip, asset, source, close }: { clip: PictureClip; asset: Asset | undefined; source: Size; close(): void }) {
  const initial = useMemo(() => evaluateClip(clip, timeWithin(clip) - clip.startMs).crop, [clip]);
  const [angle, setAngle] = useState(initial.angle), [frame, setFrame] = useState<Frame>(() => fitFrame(frameFromCrop(initial, source), initial.angle, source));
  const [aspect, setAspect] = useState<number | null>(null), [ratio, setRatio] = useState('free');
  const [localMs, setLocalMs] = useState(() => Math.min(clip.durationMs - 1, Math.max(0, playbackStore.getState().timeMs - clip.startMs))), [ready, setReady] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null), request = useRef(0);
  // 角度变化时外框收缩；记住用户最后一次定下的框，回正后能恢复
  const wanted = useRef(frame);
  const scale = Math.min((VIEW.width - 80) / source.width, (VIEW.height - 70) / source.height);
  useEffect(() => {
    const id = ++request.current;
    const sourceMs = isTimedClip(clip) ? (clip.type === 'video' && clip.freezeMs !== null ? clip.freezeMs : Math.min(clip.source.startMs + clip.source.durationMs - 1, Math.max(clip.source.startMs, clipToSourceTime(clip, localMs)))) : 0;
    void sourceImage(clip, asset, sourceMs).then((image) => {
      if (id !== request.current || !image || !canvas.current) return;
      canvas.current.width = image.width; canvas.current.height = image.height;
      canvas.current.getContext('2d')!.drawImage(image, 0, 0);
      setReady(true);
    });
  }, [clip, asset, localMs]);
  const apply = (next: Frame) => { wanted.current = next; setFrame(next); };
  const rotate = (v: number) => { setAngle(v); setFrame(fitFrame(wanted.current, v, source)); };
  const choose = (id: string) => {
    setRatio(id);
    if (id === 'free') { setAspect(null); return; }
    const value = id === 'original' ? source.width / source.height : RATIO_VALUES[id]!;
    setAspect(value); apply(frameForAspect(frame, value, angle, source));
  };
  const reset = () => { setAngle(0); setRatio('free'); setAspect(null); apply(frameFromCrop(CropSchema.parse({}), source)); };
  const drag = (e: React.PointerEvent, update: (dx: number, dy: number, shift: boolean) => Frame) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const x = e.clientX, y = e.clientY;
    const move = (ev: PointerEvent) => apply(update((ev.clientX - x) / scale, (ev.clientY - y) / scale, ev.shiftKey));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const confirm = () => {
    const crop: Crop = cropFromFrame(frame, angle, source), at = timeWithin(clip);
    dispatchAll([call('set_properties', { clipIds: [clip.id], atMs: at, properties: Object.fromEntries(Object.entries(crop).map(([k, v]) => [`crop.${k}`, v])) })], { label: '裁剪' });
    close();
  };
  const box = { left: VIEW.width / 2 + frame.x * scale, top: VIEW.height / 2 + frame.y * scale, width: frame.width * scale, height: frame.height * scale };
  return (
    <Dialog title="裁剪" width={VIEW.width + 40} onClose={close} footer={<><Button onClick={reset}>重置</Button><span style={{ flex: 1 }} /><Button onClick={close}>取消</Button><Button variant="primary" onClick={confirm}>确定</Button></>}>
      <div className={css.view} style={VIEW} data-testid="crop-view">
        <canvas ref={canvas} style={{ width: source.width * scale, height: source.height * scale, left: (VIEW.width - source.width * scale) / 2, top: (VIEW.height - source.height * scale) / 2, rotate: `${angle}deg`, visibility: ready ? 'visible' : 'hidden' }} />
        {!ready && <Spinner />}
        <div className={css.frame} data-testid="crop-frame" style={box} onPointerDown={(e) => drag(e, (dx, dy) => moveFrame(frame, dx, dy, angle, source))}>
          <i className={css.thirds} />
          {HANDLES.map(([hx, hy]) => <span key={`${hx}${hy}`} className={css.handle} data-crop-handle={`${hx},${hy}`} data-corner={(hx && hy) || undefined} style={{ left: `${(hx + 1) * 50}%`, top: `${(hy + 1) * 50}%`, cursor: resizeCursor(hx && hy ? (hx * hy > 0 ? 45 : 135) : hx ? 0 : 90) }}
            onPointerDown={(e) => drag(e, (dx, dy, shift) => resizeFrame(frame, hx, hy, dx, dy, aspect ?? (shift ? frame.width / frame.height : null), angle, source))} />)}
        </div>
        <span className={css.size}>{Math.round(frame.width)} × {Math.round(frame.height)}</span>
      </div>
      <div className={css.ratios} role="radiogroup" aria-label="裁剪比例">
        {[['free', '自由'], ['original', '原始'], ...RATIOS.map((r) => [r, r])].map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={ratio === id} onClick={() => choose(id!)}>{RATIO_VALUES[id!] ? <RatioIcon ratio={id as '16:9'} /> : null}{name}</button>)}
      </div>
      <div className={css.sliders}>
        <span>旋转</span><Slider label="裁剪旋转" value={angle} min={-45} max={45} step={0.5} origin={0} onPreview={rotate} onCommit={rotate} /><NumberField label="裁剪旋转数值" value={angle} min={-45} max={45} step={0.5} display="degree" onCommit={rotate} />
        {isTimedClip(clip) && clip.durationMs > 100 && <><span>画面时刻</span><Slider label="画面时刻" value={localMs} min={0} max={clip.durationMs - 1} step={40} onPreview={setLocalMs} onCommit={setLocalMs} /><span className={css.time}>{(localMs / 1000).toFixed(1)}s</span></>}
      </div>
    </Dialog>
  );
}
