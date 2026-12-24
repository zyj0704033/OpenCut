import {
  ROOT, alignToFrame, buildScene, catalog, collectVideo, createDraft, forEachLayer, getSequence, makeClip, msToFrame, transitionWindow,
  type Asset, type Draft, type MediaSegment, type SceneLayer,
} from '@opencut/core';
import type { FrameRequest, PlaybackController, RenderOptions, Renderer } from '@/contracts';
import { editorStore, playbackStore, shownTime } from '@/store';
import { visibleScene } from '../render/visibility.ts';
import type { AudioEngine } from './audio/client.ts';
import type { MediaDeps } from './index.ts';
import { LiveAudio } from './live-audio.ts';
import { MediaFrameSource } from './video/frames.ts';
import { PreviewQuality } from './quality.ts';
import type { MediaLibrary } from './video/library.ts';
import type { ProxyBuilder } from './video/proxy.ts';

/** 提前多久为即将出现的片段准备解码 */
const LOOKAHEAD = 1500;
/** 停下这么久后，用原片重画代理画面 */
const SETTLE = 220;
/** 精确画面这么久还没解出来，就先画最接近的一帧 */
const SKETCH = 120;
/** 同时打开的解码器超过这么多就收一收 */
const MANY = 8;

/** 监看单个素材时，临时搭一份只含该素材的草稿，走同一条播放链路 */
function assetDraft(draft: Draft, assetId: string): Draft {
  const asset = draft.assets[assetId]!, base = createDraft({ id: 'monitor' });
  const span = { id: `monitor_${assetId}`, assetId, startMs: 0, durationMs: asset.durationMs || 5000 }, source = { startMs: 0, durationMs: asset.durationMs || 1 };
  const main = { ...base.tracks[0]!, clips: asset.type === 'image' ? [makeClip({ ...span, type: 'image' })] : asset.type === 'video' ? [makeClip({ ...span, type: 'video', source })] : [] };
  const audio = asset.type === 'audio' ? [{ ...base.tracks[0]!, id: 'track_2', main: false, type: 'audio' as const, clips: [makeClip({ ...span, type: 'audio', source })] }] : [];
  return { ...base, canvas: draft.canvas, assets: { [assetId]: asset }, tracks: [...audio, main] };
}
const request = (l: SceneLayer): FrameRequest | null => ((l.clip.type === 'video' || l.clip.type === 'image') && l.asset ? { asset: l.asset, sourceMs: l.sourceMs, stream: l.clip.id } : null);

/** 一次作画：时刻，以及等它完成的调用方 */
interface Paint { timeMs: number; resolve: (() => void)[] }
/** 每个视频片段首次出现的时刻与画面，含转场提前量 */
interface Entry { atMs: number; endMs: number; request: FrameRequest }
function entries(draft: Draft, sequenceId: string): Entry[] {
  const early = new Map<string, number>();
  for (const track of getSequence(draft, sequenceId)?.tracks ?? []) track.clips.forEach((c, i) => { const w = transitionWindow(c, track.clips[i + 1]); if (w) early.set(track.clips[i + 1]!.id, w.cutMs - w.startMs); });
  return collectVideo(draft, sequenceId).flatMap((s: MediaSegment) => {
    const asset = draft.assets[s.assetId];
    if (!asset) return [];
    const atMs = Math.max(0, s.startMs - (early.get(s.clip.id) ?? 0));
    return [{ atMs, endMs: s.endMs, request: { asset, stream: s.clip.id, sourceMs: Math.min(Math.max(0, s.sourceAt(atMs)), Math.max(0, asset.durationMs - 1)) } }];
  }).sort((a, b) => a.atMs - b.atMs);
}

export function createPlayer(deps: MediaDeps, library: MediaLibrary, audio: AudioEngine, proxies: ProxyBuilder): PlaybackController {
  let canvas: HTMLCanvasElement | null = null, renderer: Renderer | null = null, frames: MediaFrameSource | null = null;
  let options: RenderOptions = {}, size = { width: 640, height: 360 };
  let context: AudioContext | null = null, master: GainNode | null = null, meters: [AnalyserNode, AnalyserNode] | null = null, live: LiveAudio | null = null;
  let loop = 0, epoch = 0, settle = 0, resume = 0, idle = 0, rush = 0, started = 0, refining = 0, target = -1, hurried = false;
  let wanted: Paint | null = null, painting = false;
  let monitorCache: { asset: Asset; canvas: Draft['canvas']; result: Draft } | null = null;
  let plan: { draft: Draft; sequenceId: string; list: Entry[] } | null = null;
  let playing: { draft: Draft; sequenceId: string } | null = null;
  const quality = new PreviewQuality();
  /** 播放时可能低于 size，停下即恢复 */
  const setScale = (scale: number): void => {
    renderer?.resize(Math.max(2, size.width * scale), Math.max(2, size.height * scale));
    if (playbackStore.getState().previewScale !== scale) playbackStore.setState({ previewScale: scale });
  };

  const source = (): { draft: Draft; sequenceId: string } => {
    const s = editorStore.getState(), asset = s.monitor.kind === 'asset' ? s.draft.assets[s.monitor.assetId] : undefined;
    if (!asset) return { draft: s.draft, sequenceId: s.sequenceId };
    if (monitorCache?.asset !== asset || monitorCache.canvas !== s.draft.canvas) monitorCache = { asset, canvas: s.draft.canvas, result: assetDraft(s.draft, asset.id) };
    return { draft: monitorCache.result, sequenceId: ROOT };
  };
  const upcoming = (now: { draft: Draft; sequenceId: string }): Entry[] => {
    if (plan?.draft !== now.draft || plan.sequenceId !== now.sequenceId) plan = { ...now, list: entries(now.draft, now.sequenceId) };
    return plan.list;
  };

  /** 画指定时刻；上一帧未画完时只保留最新请求，拖动因此始终跟手 */
  const paint = (at: number): Promise<void> => new Promise((resolve) => {
    const timeMs = shownTime(at, playbackStore.getState().durationMs);
    wanted = { timeMs, resolve: [...(wanted?.resolve ?? []), resolve] };
    clearTimeout(settle); clearTimeout(idle); refining++;
    if (painting) { hurry(); return; }
    painting = true;
    void (async () => {
      let last = 0;
      while (wanted) {
        const job: Paint = wanted;
        wanted = null; last = job.timeMs;
        const { draft, sequenceId } = source(), done = sketch(draft, sequenceId, job.timeMs);
        started = performance.now(); target = job.timeMs; hurried = false;
        if (renderer) await renderer.render(draft, sequenceId, job.timeMs, options).catch((e: unknown) => console.error(e));
        done();
        // 快速拖过很多片段时，画完即关掉已经离开画面的解码器
        if (frames && frames.open > MANY) tidy({ draft, sequenceId }, job.timeMs, 0);
        // 中途放弃的位置画的是近似画面，等新位置画好才算完成
        const next = wanted as Paint | null;
        if (hurried && next) next.resolve.unshift(...job.resolve); else job.resolve.forEach((r) => r());
      }
      painting = false;
      // 停下后只留眼前这几路解码器，片段再多内存也不增长
      idle = window.setTimeout(() => { if (!painting && !playbackStore.getState().playing) tidy(source(), last, LOOKAHEAD); }, 1500);
      if (frames?.useProxy && !playbackStore.getState().playing) settle = window.setTimeout(() => void refine(last), SETTLE);
    })();
  });
  /** 停稳后换原片重画一次，静止画面始终是最高清晰度。原片先在一旁解好再画，期间又开始拖动也不受影响 */
  const refine = async (timeMs: number): Promise<void> => {
    const mine = refining, busy = () => mine !== refining || painting || playbackStore.getState().playing;
    if (!frames || busy() || !usesProxy(timeMs)) return;
    const { draft, sequenceId } = source(), ready: Promise<unknown>[] = [];
    frames.useProxy = false;
    forEachLayer(sceneAt(draft, sequenceId, timeMs), (l) => { const q = request(l); if (q) ready.push(frames!.getFrame(q)); });
    frames.useProxy = true;
    await Promise.all(ready);
    if (!frames || busy()) return;
    frames.useProxy = false;
    await paint(timeMs).finally(() => { if (frames) frames.useProxy = true; });
  };
  /** 实际会画出来的图层：被完全盖住的不必等待 */
  const sceneAt = (draft: Draft, sequenceId: string, timeMs: number) => visibleScene(buildScene(draft, sequenceId, timeMs), options.hiddenClipIds);
  /** 高分辨率、关键帧稀疏的素材要解很多帧才到目标：等待期间逐步画出越来越接近的画面。返回停止函数 */
  const sketch = (draft: Draft, sequenceId: string, timeMs: number): (() => void) => {
    let timer = 0;
    // 换原片重画时，代理画面已经准确，不能再退回近似的
    if (!frames?.useProxy) return () => undefined;
    const requests: FrameRequest[] = [];
    let simple = true;
    const draw = (): void => {
      if (!renderer || !frames) return;
      if (!requests.length) forEachLayer(sceneAt(draft, sequenceId, timeMs), (l) => { const r = request(l); if (r) requests.push(r); if ('cutout' in l.clip && l.clip.cutout) simple = false; });
      // 抠像要逐帧计算，不为过渡画面浪费
      if (!simple) return;
      const began = performance.now();
      if (requests.length && requests.every((r) => frames!.peekFrame(r))) {
        renderer.renderNow(draft, sequenceId, timeMs, options);
        // 读一个像素等显卡画完，才知道真实耗时；画得慢的机器上少画几张，把算力留给解码
        renderer.readPixel(0, 0);
      }
      timer = window.setTimeout(draw, Math.max(SKETCH, (performance.now() - began) * 4));
    };
    timer = window.setTimeout(draw, SKETCH);
    return () => clearTimeout(timer);
  };
  /** 又有新位置：正在等的旧位置若已拖得太久，用现有画面了结它 */
  const hurry = (): void => {
    clearTimeout(rush);
    rush = window.setTimeout(() => { if (painting && wanted && wanted.timeMs !== target) { hurried = true; frames?.hurry(); } }, Math.max(0, SKETCH - (performance.now() - started)));
  };
  const usesProxy = (timeMs: number): boolean => { const { draft, sequenceId } = source(); let any = false; forEachLayer(sceneAt(draft, sequenceId, timeMs), (l) => { if (l.clip.type === 'video' && l.asset && library.proxy(l.asset)) any = true; }); return any; };

  /** 关闭用不到的解码器：保留当前画面、即将出现的片段 */
  const tidy = (now: { draft: Draft; sequenceId: string }, timeMs: number, ahead: number): void => {
    if (!frames) return;
    const used = new Set<string>();
    forEachLayer(buildScene(now.draft, now.sequenceId, timeMs), (l) => used.add(l.clip.id));
    for (const e of upcoming(now)) if (e.atMs <= timeMs + ahead && e.endMs >= timeMs - 500) used.add(e.request.stream);
    frames.retain(used);
  };
  const stop = (): void => {
    epoch++; cancelAnimationFrame(loop); live?.stop(); playing = null;
    setScale(1);
    if (context?.state === 'suspended') void context.resume();
  };
  const pause = (): void => {
    const { playing: active, timeMs } = playbackStore.getState();
    clearTimeout(resume); stop();
    if (!active) return;
    const at = alignToFrame(timeMs, source().draft.canvas.fps);
    playbackStore.setState({ playing: false, buffering: false, timeMs: at });
    void paint(at);
  };

  const openContext = async (): Promise<AudioContext> => {
    if (!context) {
      context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      master = context.createGain();
      const split = context.createChannelSplitter(2);
      meters = [context.createAnalyser(), context.createAnalyser()];
      meters.forEach((m, i) => { m.fftSize = 1024; split.connect(m, i); });
      master.connect(split); master.connect(context.destination);
      const { volume, muted } = playbackStore.getState();
      master.gain.value = muted ? 0 : volume;
      live = new LiveAudio(context, master, audio);
    }
    // 没有用户手势时浏览器会一直拒绝，不能无限等待
    if (context.state !== 'running') await Promise.race([context.resume(), new Promise((r) => setTimeout(r, 400))]);
    return context;
  };

  const play = (): void => { if (!playbackStore.getState().playing) void begin(); };
  const begin = async (): Promise<void> => {
    playbackStore.setState({ scrubMs: null });
    const state = playbackStore.getState();
    if (!state.durationMs) { playbackStore.setState({ playing: false }); return; }
    clearTimeout(resume); cancelAnimationFrame(loop);
    const mine = ++epoch, fps = source().draft.canvas.fps, from = state.timeMs >= state.durationMs - 1000 / fps / 2 ? 0 : state.timeMs, { rate } = state;
    playbackStore.setState({ playing: true, timeMs: from });
    clearTimeout(settle);
    const ctx = await openContext(), now = source();
    if (mine !== epoch) return;
    // 画面与声音都就绪再走时间，开头不丢帧
    const waiting = setTimeout(() => { if (mine === epoch) playbackStore.setState({ buffering: true }); }, 250);
    const [ready] = await Promise.all([live!.start(now, from, rate).catch((e: unknown) => { console.error('声音播放失败', e); return false; }), paint(from)]);
    clearTimeout(waiting);
    if (mine !== epoch) return;
    if (playbackStore.getState().buffering) playbackStore.setState({ buffering: false });
    playing = now;
    // 音频设备不可用时退回系统时钟，画面照常播放
    const began = performance.now(), clock = ready && ctx.state === 'running' ? () => live!.now() : () => from + (performance.now() - began) * rate;
    if (source().draft !== now.draft) live!.update(source());
    let shown = -1, complete = true, missingSince = 0, graceUntil = 0, tidied = 0, stalled = false, drawnAt = 0;
    quality.restart();
    setScale(quality.scale);
    const tick = (): void => {
      if (mine !== epoch) return;
      loop = requestAnimationFrame(tick);
      if (stalled) return;
      const { durationMs } = playbackStore.getState(), timeMs = Math.max(from, clock()), current = source();
      if (timeMs >= durationMs) {
        const { loop: again } = playbackStore.getState();
        stop();
        playbackStore.setState({ playing: false, timeMs: again ? 0 : durationMs });
        if (again) play(); else void paint(durationMs);
        return;
      }
      const frame = msToFrame(timeMs, current.draft.canvas.fps), t = performance.now();
      if (drawnAt && quality.report(t - drawnAt, 1000 / (current.draft.canvas.fps * rate), t)) setScale(quality.scale);
      drawnAt = 0;
      if (renderer && (frame !== shown || !complete || current.draft !== playing?.draft)) {
        shown = frame; playing = current;
        drawnAt = t;
        complete = renderer.renderNow(current.draft, current.sequenceId, timeMs, options);
        const loading: FrameRequest[] = [];
        if (!complete) forEachLayer(sceneAt(current.draft, current.sequenceId, timeMs), (l) => { const r = request(l); if (r && frames && !frames.peekFrame(r) && frames.isLoading(r)) loading.push(r); });
        if (!loading.length) missingSince = 0; else missingSince ||= t;
        if (missingSince && t - missingSince > 120 && t > graceUntil && ctx.state === 'running') {
          // 画面还没解出来：连同声音一起暂停，避免黑屏播放。最多等 3 秒
          stalled = true; missingSince = 0; drawnAt = 0; quality.restart();
          playbackStore.setState({ buffering: true });
          void ctx.suspend().then(() => Promise.race([Promise.all(loading.map((r) => frames?.getFrame(r))), new Promise((r) => setTimeout(r, 3000))])).then(async () => {
            if (mine !== epoch) return;
            await ctx.resume();
            graceUntil = performance.now() + 2000; stalled = false;
            playbackStore.setState({ buffering: false });
          });
        }
      }
      if (t - tidied > 200) {
        tidied = t;
        for (const e of upcoming(current)) if (e.atMs > timeMs && e.atMs <= timeMs + LOOKAHEAD * Math.max(1, rate)) frames?.peekFrame(e.request);
        tidy(current, timeMs, LOOKAHEAD * Math.max(1, rate));
      }
      playbackStore.setState({ timeMs });
    };
    tick();
  };

  const seek = (timeMs: number): Promise<void> => {
    const { playing: active, durationMs } = playbackStore.getState();
    clearTimeout(resume);
    if (active) stop();
    const at = alignToFrame(Math.min(Math.max(0, timeMs), durationMs), source().draft.canvas.fps);
    playbackStore.setState({ timeMs: at, scrubMs: null });
    const done = paint(at), mine = epoch;
    // 播放中定位后接着播放；连续拖动时等停手再继续
    if (active) void done.then(() => { if (mine !== epoch || !playbackStore.getState().playing) return; clearTimeout(resume); resume = window.setTimeout(() => void begin(), 80); });
    return done;
  };

  const scrub = (timeMs: number | null): void => {
    const { playing: active, scrubMs, durationMs, timeMs: head } = playbackStore.getState();
    if (timeMs === null) { if (scrubMs !== null) { playbackStore.setState({ scrubMs: null }); void paint(head); } return; }
    if (active || editorStore.getState().monitor.kind !== 'timeline') return;
    const at = alignToFrame(Math.min(Math.max(0, timeMs), Math.max(0, durationMs - 1)), source().draft.canvas.fps);
    if (at === scrubMs) return;
    playbackStore.setState({ scrubMs: at });
    void paint(at);
  };

  const reversedSeen = new WeakSet<Draft>();
  let warmed: string | null = null;
  const unsubscribe = [
    editorStore.subscribe((s, p) => {
      if (!s.projectId) warmed = null;
      else if (s.draft !== p.draft && warmed !== s.projectId) {
        warmed = s.projectId;
        // 刚打开草稿：让后台工作停下，界面还在搭建时就开始读取开头的素材，第一帧更早出现
        library.activity.touch();
        for (const e of upcoming(source())) if (e.atMs < 1000) void library.video(e.request.asset);
      }
      if (s.draft === p.draft && s.monitor === p.monitor && s.sequenceId === p.sequenceId) return;
      if (s.monitor !== p.monitor || s.sequenceId !== p.sequenceId || s.projectId !== p.projectId) {
        pause();
        const fresh = s.projectId !== p.projectId || s.sequenceId !== p.sequenceId, { timeMs, parkedMs, durationMs } = playbackStore.getState(), head = parkedMs ?? timeMs;
        // 看完素材回到时间线，播放头还在原处
        if (s.monitor.kind === 'asset') playbackStore.setState({ timeMs: 0, parkedMs: fresh ? 0 : head });
        else playbackStore.setState({ timeMs: fresh ? 0 : Math.min(head, durationMs), parkedMs: null });
        if (s.projectId !== p.projectId) frames?.retain(new Set());
      }
      if (playbackStore.getState().scrubMs !== null) playbackStore.setState({ scrubMs: null });
      const now = source(), { playing: active, timeMs, durationMs } = playbackStore.getState();
      if (!s.previewing && !reversedSeen.has(s.draft)) { reversedSeen.add(s.draft); for (const c of collectVideo(s.draft, s.sequenceId)) if (c.reversed) { const a = s.draft.assets[c.assetId]; if (a) proxies.reversed(a); } }
      if (active && playing) { live?.update(now); return; }
      if (timeMs > durationMs) playbackStore.setState({ timeMs: durationMs });
      const at = Math.min(timeMs, durationMs);
      tidy(now, at, 0);
      void paint(at);
    }),
    playbackStore.subscribe((s, p) => {
      if (master && (s.volume !== p.volume || s.muted !== p.muted)) master.gain.setTargetAtTime(s.muted ? 0 : s.volume, context!.currentTime, 0.01);
      if (s.rate !== p.rate && s.playing) void seek(s.timeMs);
    }),
  ];
  const repaint = (): void => { const { playing: active, scrubMs, timeMs } = playbackStore.getState(); if (!active) void paint(scrubMs ?? timeMs); };
  proxies.onReady = repaint;

  return {
    attach(next) {
      if (next === canvas) return;
      renderer?.dispose(); frames?.dispose(); renderer = null; frames = null; canvas = next;
      if (!next) { pause(); clearTimeout(settle); return; }
      frames = new MediaFrameSource(library, { ahead: 6, proxy: true });
      renderer = deps.render.createRenderer(next, { frames, content: deps.content, mattes: deps.mattes, faces: deps.faces, files: deps.files, catalog });
      renderer.onRestored(repaint);
      renderer.resize(size.width, size.height);
      void paint(playbackStore.getState().timeMs);
    },
    setViewport(next) {
      if (next.width === size.width && next.height === size.height) return;
      size = next; setScale(playing ? quality.scale : 1); repaint();
    },
    play,
    pause,
    seek,
    scrub,
    toggle: () => { if (playbackStore.getState().playing) pause(); else play(); },
    step(n) { pause(); const { fps } = source().draft.canvas; void seek(playbackStore.getState().timeMs + (n * 1000) / fps); },
    refresh: repaint,
    setRenderOptions(next) { options = next; repaint(); },
    pickColor(x, y) {
      if (!renderer) return null;
      const { width, height } = renderer.canvas, [r, g, b] = renderer.readPixel(Math.min(width - 1, x * width), Math.min(height - 1, y * height));
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    },
    getLevels() {
      if (!meters || !playbackStore.getState().playing) return { left: 0, right: 0 };
      const data = new Float32Array(1024), [left, right] = meters.map((m) => { m.getFloatTimeDomainData(data); let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v)); return Math.min(1, peak); }) as [number, number];
      return { left, right };
    },
    dispose() { unsubscribe.forEach((u) => u()); pause(); clearTimeout(settle); clearTimeout(idle); clearTimeout(rush); renderer?.dispose(); frames?.dispose(); void context?.close(); },
  };
}
