import { ROOT, alignToFrame, catalog, createDraft, forEachLayer, buildScene, makeClip, type Draft } from '@opencut/core';
import type { FrameSource, PlaybackController, RenderOptions, Renderer } from '@/contracts';
import { editorStore, playbackStore } from '@/store';
import type { MediaDeps } from './index.ts';
import { loadSegments, schedule } from './audio.ts';

/** 监看单个素材时，临时搭一份只含该素材的草稿，走同一条播放链路 */
function assetDraft(draft: Draft, assetId: string): Draft {
  const asset = draft.assets[assetId]!, base = createDraft({ id: 'monitor' });
  const span = { id: 'clip_1', assetId, startMs: 0, durationMs: asset.durationMs || 5000 }, source = { startMs: 0, durationMs: asset.durationMs || 1 };
  const main = { ...base.tracks[0]!, clips: asset.type === 'image' ? [makeClip({ ...span, type: 'image' })] : asset.type === 'video' ? [makeClip({ ...span, type: 'video', source })] : [] };
  const audio = asset.type === 'audio' ? [{ ...base.tracks[0]!, id: 'track_2', main: false, type: 'audio' as const, clips: [makeClip({ ...span, type: 'audio', source })] }] : [];
  return { ...base, canvas: draft.canvas, assets: { [assetId]: asset }, tracks: [...audio, main] };
}

export function createPlayer(deps: MediaDeps, createFrames: () => FrameSource): PlaybackController {
  let canvas: HTMLCanvasElement | null = null, renderer: Renderer | null = null, frames: FrameSource | null = null;
  let options: RenderOptions = {}, size = { width: 640, height: 360 };
  let context: AudioContext | null = null, master: GainNode | null = null, meter: AnalyserNode | null = null;
  let nodes: AudioBufferSourceNode[] = [], loop = 0, epoch = 0, wanted: { timeMs: number; resolve: (() => void)[] } | null = null, painting = false;
  let monitorCache: { draft: Draft; id: string; result: Draft } | null = null;

  const source = (): { draft: Draft; sequenceId: string } => {
    const s = editorStore.getState();
    if (s.monitor.kind === 'timeline') return { draft: s.draft, sequenceId: s.sequenceId };
    const id = s.monitor.assetId;
    if (monitorCache?.draft.assets[id] !== s.draft.assets[id] || monitorCache?.id !== id) monitorCache = { draft: s.draft, id, result: assetDraft(s.draft, id) };
    return { draft: monitorCache!.result, sequenceId: ROOT };
  };
  /** 画指定时刻；上一帧未画完时只保留最新请求 */
  const paint = (timeMs: number): Promise<void> => new Promise((resolve) => {
    wanted = { timeMs, resolve: [...(wanted?.resolve ?? []), resolve] };
    if (painting) return;
    painting = true;
    void (async () => {
      while (wanted) {
        const job = wanted; wanted = null;
        const { draft, sequenceId } = source();
        if (renderer) await renderer.render(draft, sequenceId, job.timeMs, options).catch((e: unknown) => console.error(e));
        job.resolve.forEach((r) => r());
      }
      painting = false;
    })();
  });
  const silence = () => { for (const n of nodes) { try { n.stop(); } catch { /* 尚未开始 */ } n.disconnect(); } nodes = []; };
  const pause = () => {
    epoch++; cancelAnimationFrame(loop); silence();
    if (playbackStore.getState().playing) { playbackStore.setState({ playing: false, buffering: false }); void paint(playbackStore.getState().timeMs); }
  };
  const play = async () => {
    const state = playbackStore.getState();
    if (state.playing || !state.durationMs) return;
    const mine = ++epoch;
    const from = state.timeMs >= state.durationMs - 1 ? 0 : state.timeMs;
    playbackStore.setState({ playing: true, timeMs: from });
    context ??= new AudioContext({ latencyHint: 'interactive' });
    if (!master) { master = context.createGain(); meter = context.createAnalyser(); master.connect(meter).connect(context.destination); }
    await context.resume();
    const { draft, sequenceId } = source();
    const segments = await loadSegments(deps.files, draft, sequenceId);
    if (mine !== epoch) return;
    const { rate, volume, muted } = playbackStore.getState(), began = context.currentTime + 0.05;
    master.gain.value = muted ? 0 : volume;
    if (rate === 1) for (const [segment, buffer] of segments) { const n = schedule(context, master, segment, buffer, from, began); if (n) nodes.push(n); }
    const tick = () => {
      if (mine !== epoch) return;
      const { durationMs } = playbackStore.getState(), timeMs = from + Math.max(0, context!.currentTime - began) * 1000 * rate;
      if (timeMs >= durationMs) { playbackStore.setState({ timeMs: durationMs }); pause(); if (playbackStore.getState().loop) { playbackStore.setState({ timeMs: 0 }); void play(); } return; }
      const now = source();
      renderer?.renderNow(now.draft, now.sequenceId, timeMs, options);
      playbackStore.setState({ timeMs });
      loop = requestAnimationFrame(tick);
    };
    tick();
  };
  const seek = (timeMs: number): Promise<void> => {
    const playing = playbackStore.getState().playing;
    if (playing) { epoch++; cancelAnimationFrame(loop); silence(); playbackStore.setState({ playing: false }); }
    const { durationMs } = playbackStore.getState();
    const at = alignToFrame(Math.min(Math.max(0, timeMs), durationMs), source().draft.canvas.fps);
    playbackStore.setState({ timeMs: at });
    const done = paint(at);
    if (playing) void done.then(play);
    return done;
  };
  editorStore.subscribe((s, p) => {
    if (s.draft === p.draft && s.monitor === p.monitor && s.sequenceId === p.sequenceId) return;
    if (s.monitor !== p.monitor || s.sequenceId !== p.sequenceId || s.projectId !== p.projectId) { pause(); playbackStore.setState({ timeMs: 0 }); }
    const { draft, sequenceId } = source(), t = playbackStore.getState();
    if (frames) { const used = new Set<string>(); forEachLayer(buildScene(draft, sequenceId, t.timeMs), (l) => used.add(l.clip.id)); frames.retain(used); }
    if (t.playing) { if (s.committed !== p.committed) void seek(t.timeMs); } else void paint(t.timeMs);
  });
  playbackStore.subscribe((s, p) => {
    if (master && (s.volume !== p.volume || s.muted !== p.muted)) master.gain.value = s.muted ? 0 : s.volume;
    if (s.rate !== p.rate && s.playing) void seek(s.timeMs);
  });
  return {
    attach(next) {
      if (next === canvas) return;
      renderer?.dispose(); frames?.dispose(); renderer = null; frames = null; canvas = next;
      if (!next) { pause(); return; }
      frames = createFrames();
      renderer = deps.render.createRenderer(next, { frames, content: deps.content, mattes: deps.mattes, files: deps.files, catalog });
      renderer.onRestored(() => void paint(playbackStore.getState().timeMs));
      renderer.resize(size.width, size.height);
      void paint(playbackStore.getState().timeMs);
    },
    setViewport(next) { if (next.width === size.width && next.height === size.height) return; size = next; renderer?.resize(next.width, next.height); void paint(playbackStore.getState().timeMs); },
    play: () => void play(), pause, seek,
    toggle: () => { if (playbackStore.getState().playing) pause(); else void play(); },
    step(n) { pause(); const { fps } = source().draft.canvas; void seek(playbackStore.getState().timeMs + (n * 1000) / fps); },
    refresh: () => void paint(playbackStore.getState().timeMs),
    setRenderOptions(next) { options = next; void paint(playbackStore.getState().timeMs); },
    pickColor(x, y) {
      if (!renderer) return null;
      const [r, g, b] = renderer.readPixel(Math.min(size.width - 1, x * size.width), Math.min(size.height - 1, y * size.height));
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    },
    getLevels() {
      if (!meter || !playbackStore.getState().playing) return { left: 0, right: 0 };
      const data = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(data);
      const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      return { left: peak, right: peak };
    },
    dispose() { pause(); renderer?.dispose(); frames?.dispose(); void context?.close(); },
  };
}
