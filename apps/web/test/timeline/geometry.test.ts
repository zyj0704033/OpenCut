import { DraftEditor, call, createDraft, type Draft, type Track } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import {
  ROW_GAP, clampHeight, filmStep, filmTiles, fitZoom, insertionY, layoutRows, levelToVolume, magnetIndex, reorderTracks, resolveDrop, rowsHeight, rulerScale, shortDuration, signedDuration, tickLabel, tickMs, visibleClips, volumeToLevel, waveHeight, windowFor, zoomRange,
} from '../../src/timeline/geometry.ts';

const asset = { type: 'image' as const, name: 'a.png', source: { kind: 'url' as const, url: 'a' }, width: 100, height: 100 };
function sample(): Draft {
  const editor = new DraftEditor(createDraft({ id: 'draft_t' }));
  const r = editor.run([
    call('add_asset', asset), call('add_asset', { ...asset, type: 'audio', source: { kind: 'url', url: 'b' }, durationMs: 9000, hasAudio: true }),
    ...[2000, 3000, 1000].map((durationMs) => ({ name: 'add_clip', params: { assetId: '$0.assetId', durationMs } })),
    { name: 'add_clip', params: { assetId: '$0.assetId', trackId: 'overlay', atMs: 500, durationMs: 1000 } }, { name: 'add_clip', params: { assetId: '$1.assetId', atMs: 0 } }, call('add_text', { content: '字', atMs: 0 }),
  ]);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.draft;
}
const find = (d: Draft, test: (t: Track) => boolean) => d.tracks.find(test)!;

describe('轨道落点', () => {
  const draft = sample(), rows = layoutRows(draft.tracks), main = find(draft, (t) => t.main), overlay = find(draft, (t) => t.type === 'video' && !t.main), text = find(draft, (t) => t.type === 'text'), audio = find(draft, (t) => t.type === 'audio');
  const middle = (id: string) => { const r = rows.find((x) => x.track.id === id)!; return r.top + r.height / 2; };

  it('自上而下：文字、画中画、主轨、音频', () => {
    expect(rows.map((r) => r.track.id)).toEqual([text.id, overlay.id, main.id, audio.id]);
    expect(rowsHeight(rows)).toBe(28 + 56 + 72 + 50 + ROW_GAP * 3);
  });
  it('指针在能放的轨道上即落在该轨道', () => {
    expect(resolveDrop(rows, middle(main.id), 'video')).toEqual({ kind: 'track', trackId: main.id, main: true });
    expect(resolveDrop(rows, middle(overlay.id), 'video')).toEqual({ kind: 'track', trackId: overlay.id, main: false });
    expect(resolveDrop(rows, middle(audio.id), 'audio')).toEqual({ kind: 'track', trackId: audio.id, main: false });
  });
  it('缝隙和最外侧新建轨道，下标与命令一致', () => {
    expect(resolveDrop(rows, -30, 'video')).toEqual({ kind: 'new', index: draft.tracks.length });
    const gap = rows.find((r) => r.track.id === main.id)!.top - ROW_GAP / 2;
    expect(resolveDrop(rows, gap, 'video')).toEqual({ kind: 'new', index: draft.tracks.indexOf(main) + 1 });
    expect(resolveDrop(rows, rowsHeight(rows) + 40, 'audio')).toEqual({ kind: 'new', index: 0 });
  });
  it('不兼容的位置取最近的合法轨道，音频不会跑到主轨上方', () => {
    expect(resolveDrop(rows, middle(main.id), 'audio')).toEqual({ kind: 'track', trackId: audio.id, main: false });
    expect(resolveDrop(rows, middle(audio.id), 'video')).toEqual({ kind: 'track', trackId: main.id, main: true });
    const y = resolveDrop(rows, middle(overlay.id), 'text');
    expect(y).toEqual({ kind: 'track', trackId: text.id, main: false });
  });
  it('拖动轨道头换位：越过邻居中线才换，其余轨道让出正好一行', () => {
    const top = (id: string) => rows.find((r) => r.track.id === id)!.top;
    expect(reorderTracks(rows, text.id, 20)).toEqual({ index: draft.tracks.indexOf(text), offsets: new Map() });
    // 文字（28）下移越过画中画（56）的中线
    const moved = reorderTracks(rows, text.id, 34);
    expect(moved.index).toBe(draft.tracks.indexOf(overlay));
    expect(moved.offsets.get(overlay.id)).toBe(-(28 + ROW_GAP)); expect(moved.offsets.get(text.id)).toBe(56 + ROW_GAP);
    expect(moved.offsets.has(main.id)).toBe(false);
    // 往下再远也不会越过主轨
    expect(reorderTracks(rows, text.id, 900).index).toBe(draft.tracks.indexOf(main) + 1);
    expect(reorderTracks(rows, overlay.id, -40).index).toBe(draft.tracks.indexOf(text));
    // 与命令的结果一致
    const editor = new DraftEditor(draft), r = editor.dispatch('move_track', { trackId: text.id, index: moved.index });
    expect(r.ok).toBe(true);
    expect(layoutRows(editor.draft.tracks).find((x) => x.track.id === text.id)!.top).toBe(top(text.id) + moved.offsets.get(text.id)!);
  });
  it('轨道高度有上下限，波形条随高度变化', () => {
    expect([clampHeight(main, 10), clampHeight(main, 999), clampHeight(text, 5), clampHeight(audio, 60.4)]).toEqual([38, 220, 22, 60]);
    expect(waveHeight(40)).toBe(0); expect(waveHeight(72)).toBe(19); expect(waveHeight(220)).toBe(59);
  });
  it('变化量：一秒内按帧显示', () => {
    expect([signedDuration(100, 30), signedDuration(-967, 30), signedDuration(0, 30), signedDuration(-2500, 30)]).toEqual(['+3 帧', '-29 帧', '+0 帧', '-2.5s']);
  });
  it('锁定的轨道不接收内容', () => {
    const locked = layoutRows(draft.tracks.map((t) => (t.id === text.id ? { ...t, locked: true } : t)));
    expect(resolveDrop(locked, middle(text.id), 'text').kind).toBe('new');
  });
  it('新轨道的插入线画在它下方最近的已有轨道之上', () => {
    const extra: Track = { ...overlay, id: 'track_new', clips: [] }, tracks = [...draft.tracks];
    tracks.splice(tracks.indexOf(main) + 1, 0, extra);
    expect(insertionY(rows, tracks, 'track_new')).toBe(rows.find((r) => r.track.id === main.id)!.top - ROW_GAP / 2);
    expect(insertionY(rows, [extra, ...draft.tracks], 'track_new')).toBe(rowsHeight(rows) + ROW_GAP / 2);
  });
  it('磁吸插入点：原地不动时次序不变，越过邻居中点才换位', () => {
    const [a, b, c] = main.clips as [typeof main.clips[number], typeof main.clips[number], typeof main.clips[number]];
    const at = (moving: string, ms: number) => magnetIndex(main.clips, new Set([moving]), ms);
    for (const ms of [2001, 3500, 4999]) expect(at(b.id, ms)).toBe(1);
    expect(at(b.id, 5501)).toBe(2);
    expect(at(b.id, 900)).toBe(0);
    expect(at(a.id, 1999)).toBe(0);
    expect(at(c.id, 5600)).toBe(2);
  });
});

describe('可见范围与缩放', () => {
  const clips = Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, startMs: i * 100, durationMs: 100 })) as never as Track['clips'];
  it('只取相交的片段', () => {
    const v = visibleClips(clips, 5000, 6000);
    expect([v[0]!.startMs, v[v.length - 1]!.startMs]).toEqual([4900, 6000]);
    expect(visibleClips(clips, -100, 1e9)).toBe(clips);
    expect(visibleClips([], 0, 10)).toEqual([]);
  });
  it('渲染窗口覆盖视口并量化', () => {
    for (const s of [0, 1, 333, 9999]) { const w = windowFor(s, 1200); expect(w.from).toBeLessThanOrEqual(s); expect(w.to).toBeGreaterThanOrEqual(s + 1200); expect(Math.abs(w.from % 640)).toBe(0); }
    expect(windowFor(10, 1200)).toEqual(windowFor(60, 1200));
  });
  it('适应窗口能放下全部内容，且在缩放范围内', () => {
    for (const ms of [500, 10_000, 600_000, 4 * 3_600_000]) { const px = fitZoom(ms, 1200), { min, max } = zoomRange(ms, 1200); expect((ms * px) / 1000).toBeLessThan(1200); expect(px).toBeGreaterThanOrEqual(min); expect(px).toBeLessThanOrEqual(max); expect((ms * max) / 1000).toBeLessThan(33_000_000); }
  });
});

describe('标尺', () => {
  it('任何缩放下文字刻度都不拥挤', () => {
    for (let px = 0.0001; px < 2.4; px *= 1.3) for (const fps of [24, 25, 30, 60]) { const s = rulerScale(px, fps); expect(tickMs(s, 1, fps) * px).toBeGreaterThanOrEqual(px < 0.00001 ? 0 : 60); }
  });
  it('放大到帧级显示帧号，整秒显示时间', () => {
    const s = rulerScale(1.5, 30);
    expect(s.unit).toBe('frame');
    expect(tickLabel(s, 30 / s.major, 30)).toBe('00:01');
    expect(tickLabel(s, 1, 30)).toBe(`${s.major}f`);
    expect(tickLabel({ unit: 'ms', major: 60_000, parts: 6 }, 61, 30)).toBe('01:01:00');
  });
  it('时长文字', () => { expect([shortDuration(1500), shortDuration(65_000), shortDuration(3_725_000)]).toEqual(['1.5s', '1:05', '1:02:05']); });
});

describe('音量线与缩略图', () => {
  it('增益与高度互逆', () => { for (const g of [0.01, 0.25, 0.5, 1, 2, 5, 10]) expect(levelToVolume(volumeToLevel(g))).toBeCloseTo(g, 5); expect(volumeToLevel(0)).toBe(0); expect(volumeToLevel(10)).toBeCloseTo(1); });
  const base = { source: { startMs: 0, durationMs: 60_000 }, speed: { mode: 'constant' as const, rate: 1 }, reversed: false };
  it('格子铺满范围，时刻随素材递增', () => {
    const tiles = filmTiles(base, 0.1, 60, 100, 700, 60_000);
    expect(tiles[0]!.x).toBeLessThanOrEqual(100);
    expect(tiles[tiles.length - 1]!.x + 60).toBeGreaterThanOrEqual(700);
    expect(tiles.map((t) => t.sourceMs)).toEqual([...tiles.map((t) => t.sourceMs)].sort((a, b) => a - b));
  });
  it('裁掉左侧后，剩余画面留在原位并复用同一批缩略图', () => {
    const before = filmTiles(base, 0.1, 60, 0, 900, 60_000), after = filmTiles({ ...base, source: { startMs: 2050, durationMs: 57_950 } }, 0.1, 60, 0, 600, 60_000);
    const positions = new Map(before.map((t) => [Math.round(t.x), t.sourceMs]));
    for (const t of after.slice(1)) expect(positions.get(Math.round(t.x + 205))).toBe(t.sourceMs);
  });
  it('倒放时画面倒序，且不越过素材末尾', () => {
    const tiles = filmTiles({ ...base, reversed: true }, 0.05, 60, 0, 3000, 60_000);
    expect(tiles[0]!.sourceMs).toBeGreaterThan(tiles[tiles.length - 1]!.sourceMs);
    expect(Math.max(...tiles.map((t) => t.sourceMs))).toBeLessThan(60_000);
  });
  it('取帧步长分档，不随缩放连续变化', () => { expect(new Set([600, 700, 800, 900, 999].map(filmStep)).size).toBe(1); expect(filmStep(40)).toBe(40); });
});
