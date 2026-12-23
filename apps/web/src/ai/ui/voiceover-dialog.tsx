import { Mic, Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { TextClip } from '@opencut/core';
import { editorStore, playbackStore } from '@/store';
import { Button, Dialog, Field, NumberField, Segmented, Slider, TextArea, openDialog } from '@/ui';
import { clipsOf } from '../features/common.ts';
import { encodeWav } from '../features/voiceover.ts';
import { runJob } from '../jobs.ts';
import { MODELS, VOICES, modelSize } from '../models/registry.ts';
import { megabytes } from '../jobs.ts';
import { runSmartTool } from '../run.ts';
import { aiSettings } from '../settings.ts';
import { callAi } from '../worker/client.ts';
import { InlineJob, useJobRunning } from './job-indicator.tsx';
import css from './ai.module.css';

export const openVoiceover = (clipIds: string[] = []): void => { openDialog((close) => <VoiceoverDialog clipIds={clipIds} onClose={close} />); };
const AUDITION = '试听音色', RUN = '文本朗读';
const samples = new Map<string, string>();

function VoiceoverDialog({ clipIds, onClose }: { clipIds: string[]; onClose(): void }) {
  const { draft, sequenceId } = editorStore.getState();
  const texts = clipsOf(draft, sequenceId).filter((c): c is TextClip => c.type === 'text'), captions = texts.filter((c) => c.caption);
  const [source, setSource] = useState<'selected' | 'captions' | 'input'>(clipIds.length ? 'selected' : 'input'), [text, setText] = useState('');
  const voice = aiSettings((s) => s.voice), set = aiSettings((s) => s.set), [speed, setSpeed] = useState(1), [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null), busy = useJobRunning([AUDITION, RUN]);
  useEffect(() => () => audio.current?.pause(), []);
  const audition = async (id: string) => {
    audio.current?.pause();
    if (playing === id) { setPlaying(null); return; }
    let url = samples.get(id);
    if (!url) {
      const v = VOICES.find((x) => x.id === id)!;
      const r = await runJob(AUDITION, (job) => callAi('speak', { text: v.language === 'zh' ? '你好，很高兴为你的视频配音。' : 'Hello, this is how I sound in your video.', voice: id, speed: 1 }, { signal: job.signal, onProgress: job.worker('合成声音') }));
      if (!r) return;
      samples.set(id, (url = URL.createObjectURL(encodeWav(r.samples, r.sampleRate))));
    }
    const player = (audio.current = new Audio(url));
    player.onended = () => setPlaying(null);
    setPlaying(id);
    await player.play().catch(() => setPlaying(null));
  };
  const start = () => {
    audio.current?.pause();
    void runSmartTool('text_to_speech', { voice, speed, ...(source === 'input' ? { text, atMs: Math.round(playbackStore.getState().timeMs) } : { clipIds: source === 'selected' ? clipIds : captions.map((c) => c.id) }) });
    onClose();
  };
  const options = [...(clipIds.length ? [{ value: 'selected' as const, label: `选中的文字（${clipIds.length}）` }] : []), ...(captions.length ? [{ value: 'captions' as const, label: `全部字幕（${captions.length}）` }] : []), { value: 'input' as const, label: '输入文字' }];
  return (
    <Dialog title="文本朗读" width={480} onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" icon={Mic} disabled={busy || (source === 'input' && !text.trim())} onClick={start}>生成朗读</Button></>}>
      <div className={css.voiceover}>
        {options.length > 1 && <Segmented label="朗读内容" value={source} options={options} onChange={(v) => setSource(v)} />}
        {source === 'input' ? <TextArea autoFocus aria-label="要朗读的文字" rows={4} value={text} placeholder="输入要朗读的文字，支持中文和英文，会放在播放头位置" onChange={(e) => setText(e.target.value)} /> : <p className={css.hint}>每段声音放在对应文字的位置；念不完时会自动加快一点</p>}
        <div className={css.voices} role="radiogroup" aria-label="音色">
          {VOICES.map((v) => (
            <div key={v.id} data-on={v.id === voice || undefined}>
              <button type="button" role="radio" aria-checked={v.id === voice} onClick={() => set({ voice: v.id })}>{v.name}</button>
              <button type="button" aria-label={`试听${v.name}`} disabled={busy} onClick={() => void audition(v.id)}>{playing === v.id ? <Square size={10} fill="currentColor" /> : <Play size={11} fill="currentColor" />}</button>
            </div>
          ))}
        </div>
        <Field label="语速" onReset={() => setSpeed(1)}><Slider label="语速" min={0.6} max={1.6} step={0.05} origin={1} value={speed} onPreview={setSpeed} onCommit={setSpeed} /><NumberField label="语速" min={0.6} max={1.6} step={0.05} value={speed} onCommit={setSpeed} /></Field>
        <InlineJob titles={[AUDITION]} />
        <small className={css.hint}>在本机合成，首次使用需下载约 {megabytes(modelSize(MODELS.voice) + modelSize(MODELS.lexicon))} 的语音模型</small>
      </div>
    </Dialog>
  );
}
