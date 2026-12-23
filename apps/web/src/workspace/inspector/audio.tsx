import { call, catalog, type Clip, type TimedClip } from '@opencut/core';
import { AudioLines, Unlink } from 'lucide-react';
import { useState } from 'react';
import { dispatch, selectClips, useEditor } from '@/store';
import { Button, Empty, Section, Segmented } from '@/ui';
import { ParamRows, PropertyRow } from './rows.tsx';
import { TileGrid } from './resource-grid.tsx';
import css from './inspector.module.css';

/** 变声图标：由 ID 生成固定的声波形状，便于区分 */
function VoiceIcon({ id }: { id: string }) {
  let seed = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  const bars = Array.from({ length: 9 }, () => { seed = (seed * 1103515245 + 12345) >>> 0; return 0.18 + ((seed >>> 8) % 100) / 140; });
  return <svg viewBox="0 0 40 40">{bars.map((h, i) => <rect key={i} x={6.6 + i * 3} y={20 - h * 13} width={1.8} height={h * 26} rx={0.9} fill="currentColor" />)}</svg>;
}
export function AudioTab({ clips }: { clips: readonly Clip[] }) {
  const [page, setPage] = useState<'basic' | 'voice'>('basic'), first = clips[0] as TimedClip, ids = clips.map((c) => c.id);
  const assets = useEditor((s) => s.draft.assets), shortest = Math.min(...clips.map((c) => c.durationMs));
  const videos = clips.filter((c) => c.type === 'video'), detached = videos.filter((c) => c.audioDetached), voice = first.audio.voiceEffect, resource = voice ? catalog.getOf('voiceEffect', voice.resourceId) : undefined;
  if (detached.length === clips.length) {
    return <Empty icon={Unlink}>声音已分离到单独的音频片段<br /><br /><Button onClick={() => dispatch('restore_audio', { clipIds: ids })}>还原音频</Button></Empty>;
  }
  if (clips.every((c) => c.type === 'video' && (!assets[c.assetId]?.hasAudio || c.freezeMs !== null))) return <Empty icon={AudioLines}>{videos.some((c) => c.freezeMs !== null) ? '定格画面没有声音' : '该视频没有音轨'}</Empty>;
  return (
    <>
      <div className={css.pages}><Segmented label="音频分类" value={page} options={[{ value: 'basic', label: '基本' }, { value: 'voice', label: '声音效果' }]} onChange={(v) => setPage(v)} /></div>
      {page === 'basic' ? (
        <>
          <Section title="基本">
            <PropertyRow clips={clips} path="audio.volume" />
            <PropertyRow clips={clips} path="audio.fadeInMs" range={[0, Math.min(10_000, shortest)]} />
            <PropertyRow clips={clips} path="audio.fadeOutMs" range={[0, Math.min(10_000, shortest)]} />
            <PropertyRow clips={clips} path="audio.muted" />
          </Section>
          <Section title="优化">
            <PropertyRow clips={clips} path="audio.denoise" />
            <PropertyRow clips={clips} path="audio.normalize" />
          </Section>
          {videos.length === clips.length && (
            <Section title="音频分离"><Button block icon={Unlink} onClick={() => { const r = dispatch('detach_audio', { clipIds: ids }); if (r.ok) selectClips(r.result.audioClipIds); }}>分离为独立音频片段</Button></Section>
          )}
        </>
      ) : (
        <>
          <Section title="变调"><PropertyRow clips={clips} path="audio.pitch" /></Section>
          <Section title="变声">
            <TileGrid tiles={catalog.list('voiceEffect').map((r) => ({ id: r.id, name: r.name, hint: r.description, thumb: () => <VoiceIcon id={r.id} /> }))} activeId={voice?.resourceId ?? null} noneLabel="原声"
              onPick={(resourceId) => dispatch('set_voice_effect', { clipIds: ids, resourceId }, { label: `变声：${catalog.get(resourceId)!.name}` })} onNone={() => voice && dispatch('set_voice_effect', { clipIds: ids, resourceId: null }, { label: '取消变声' })} />
            {voice && <ParamRows defs={resource?.params} params={voice.params} calls={(patch) => [call('set_voice_effect', { clipIds: ids, resourceId: voice.resourceId, params: { ...voice.params, ...patch } })]} />}
          </Section>
        </>
      )}
    </>
  );
}
