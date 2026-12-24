import { Mic, Square, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { importFiles } from '@/app/import.ts';
import { services } from '@/app/services.ts';
import { Microphone, alignRecording } from '@/engine/media/audio/microphone.ts';
import { wavBlob } from '@/engine/media/audio/wav.ts';
import { dispatch, editorStore, headTime, playbackStore, selectClips, setMonitor } from '@/store';
import { Button, IconButton, Select, Switch, toast } from '@/ui';
import { usePrefs, prefsStore } from '../state.ts';
import css from './player.module.css';

/** 短于此的录音多半是误触 */
const SHORTEST_MS = 200, COUNT = 3;
const recordStore = create<{ open: boolean }>(() => ({ open: false }));
export function openRecorder(): void { setMonitor({ kind: 'timeline' }); recordStore.setState({ open: true }); }
export const recorderOpen = (): boolean => recordStore.getState().open;
export function RecorderHost() { return recordStore((s) => s.open) ? <Recorder onClose={() => recordStore.setState({ open: false })} /> : null; }

const clock = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${(Math.floor(ms / 100) / 10 % 60).toFixed(1).padStart(4, '0')}`;

/** 录旁白：对着正在播放的画面说话，录好的声音落在开始录的位置 */
function Recorder({ onClose }: { onClose(): void }) {
  const [mic, setMic] = useState<Microphone | null>(null), [devices, setDevices] = useState<{ id: string; label: string }[]>([]), [phase, setPhase] = useState<'setup' | 'count' | 'live' | 'saving'>('setup'), [count, setCount] = useState(COUNT);
  const deviceId = usePrefs((s) => s.recordDevice), quiet = usePrefs((s) => s.recordQuiet);
  const meter = useRef<HTMLElement>(null), wave = useRef<HTMLCanvasElement>(null), time = useRef<HTMLSpanElement>(null), peaks = useRef<number[]>([]), live = useRef({ mic, phase }), session = useRef<{ fromMs: number; begunAt: number; playedAt: number | null; stop(): void } | null>(null);
  live.current = { mic, phase };

  useEffect(() => {
    let gone = false, opened: Microphone | null = null;
    void (async () => {
      try {
        opened = await Microphone.open(deviceId ?? undefined).catch((e: unknown) => { if (!deviceId) throw e; prefsStore.setState({ recordDevice: null }); return Microphone.open(); });
        if (gone) { opened.close(); return; }
        opened.onEnded = () => { toast.error('麦克风已断开'); void finish(); };
        setMic(opened); setDevices(await Microphone.devices());
      } catch (e) { if (!gone) { toast.error((e as Error).message); onClose(); } }
    })();
    return () => { gone = true; opened?.close(); setMic(null); };
  }, [deviceId]);
  useEffect(() => () => session.current?.stop(), []);

  // 电平、计时与波形：直接画，不触发重绘
  useEffect(() => {
    let frame = requestAnimationFrame(function tick() {
      frame = requestAnimationFrame(tick);
      const m = live.current.mic;
      if (meter.current) meter.current.style.setProperty('--level', String(Math.min(1, Math.sqrt(m?.level ?? 0))));
      if (time.current && session.current) time.current.textContent = clock(performance.now() - session.current.begunAt);
      const c = wave.current, g = c?.getContext('2d');
      if (!c || !g) return;
      const w = (c.width = c.clientWidth * devicePixelRatio), h = (c.height = c.clientHeight * devicePixelRatio), step = 3 * devicePixelRatio, list = peaks.current.slice(-Math.floor(w / step));
      g.fillStyle = '#ff7b81';
      list.forEach((p, i) => { const b = Math.max(1, Math.sqrt(p) * h * 0.92); g.fillRect(w - (list.length - i) * step, (h - b) / 2, step * 0.6, b); });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const begin = async () => {
    const { player } = services().media, fromMs = headTime(), before = { muted: playbackStore.getState().muted, rate: playbackStore.getState().rate, loop: playbackStore.getState().loop };
    if (!mic) return;
    player.pause();
    await player.seek(fromMs);
    for (let n = COUNT; n > 0; n--) { setPhase('count'); setCount(n); await new Promise((r) => setTimeout(r, 800)); if (live.current.phase !== 'count' && n < COUNT) return; }
    if (live.current.phase === 'saving' || !recorderOpen()) return;
    peaks.current = [];
    mic.onChunk = (data) => { let p = 0; for (const v of data) p = Math.max(p, Math.abs(v)); peaks.current.push(p); };
    playbackStore.setState({ rate: 1, loop: false, ...(quiet ? { muted: true } : {}) });
    const mine = { fromMs, begunAt: performance.now(), playedAt: null as number | null, stop: () => { off(); player.pause(); playbackStore.setState(before); session.current = null; } };
    // 画面真正动起来的那一刻，才是时间线上的起点
    const off = playbackStore.subscribe((s) => { if (mine.playedAt === null && s.playing && !s.buffering && s.timeMs > fromMs) mine.playedAt = performance.now() - (s.timeMs - fromMs); });
    session.current = mine;
    mic.start();
    setPhase('live');
    // 已到片尾或时间线还空着时，只录音不播放
    if (fromMs < playbackStore.getState().durationMs - 50) player.play(); else mine.playedAt = performance.now();
  };
  const finish = async () => {
    const s = session.current, recording = live.current.mic?.stop();
    s?.stop();
    if (!s || !recording) { setPhase('setup'); return; }
    setPhase('saving');
    const chunks = alignRecording(recording, (s.playedAt ?? recording.startedAt) - recording.startedAt), lengthMs = (chunks.reduce((n, c) => n + c.length, 0) / recording.sampleRate) * 1000;
    if (lengthMs < SHORTEST_MS) { toast.info('录音太短，没有保存'); setPhase('setup'); return; }
    const { draft, sequenceId } = editorStore.getState(), n = Object.values(draft.assets).filter((a) => /^录音 \d+\.wav$/.test(a.name)).length + 1;
    const [assetId] = await importFiles([new File([wavBlob(chunks, recording.sampleRate)], `录音 ${n}.wav`, { type: 'audio/wav' })], { folder: '录音' });
    if (assetId) { const r = dispatch('add_clip', { assetId, atMs: s.fromMs, sequenceId }, { label: '录音' }); if (r.ok) selectClips([r.result.clipId]); }
    onClose();
  };
  const discard = () => { live.current.mic?.stop(); session.current?.stop(); live.current.phase = 'setup'; setPhase('setup'); };

  // 录音时空格不再是播放暂停：空格或回车结束，Esc 放弃
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const { phase: p } = live.current;
      if (p === 'setup' ? e.key !== 'Escape' : !['Escape', ' ', 'Enter'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      if (p === 'setup') onClose(); else if (p === 'count' || (p === 'live' && e.key === 'Escape')) discard(); else if (p === 'live') void finish();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const recording = phase === 'live';
  return (
    <>
      {phase === 'count' && <span className={css.countdown} key={count} aria-live="assertive">{count}</span>}
      <div className={css.recorder} role="group" aria-label="录音" data-live={recording || undefined} onPointerDown={(e) => e.stopPropagation()}>
        {phase === 'setup' ? <>
          <span className={css.micLevel} aria-hidden><Mic size={15} /><i ref={meter as React.RefObject<HTMLElement>} /></span>
          <Select label="麦克风" value={mic?.deviceId ?? null} placeholder={mic ? '麦克风' : '正在打开麦克风…'} disabled={!devices.length} options={devices.map((d) => ({ value: d.id, label: d.label }))} onChange={(id) => prefsStore.setState({ recordDevice: id })} />
          <label><Switch label="录音时静音原声" checked={quiet} onChange={(v) => prefsStore.setState({ recordQuiet: v })} />录音时静音原声</label>
          <Button variant="danger" icon={Mic} disabled={!mic} onClick={() => void begin()}>开始录音</Button>
          <IconButton size="s" icon={X} label="关闭录音" onClick={onClose} />
        </> : <>
          <i className={css.recDot} /><span ref={time} className={css.recTime}>00:00.0</span>
          <canvas ref={wave} aria-hidden />
          <IconButton size="s" icon={Trash2} label="放弃这次录音" disabled={phase === 'saving'} onClick={discard} />
          <Button variant="primary" icon={Square} disabled={!recording} onClick={() => void finish()}>{phase === 'saving' ? '正在保存…' : '完成'}</Button>
        </>}
      </div>
    </>
  );
}
