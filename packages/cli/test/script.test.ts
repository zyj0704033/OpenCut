import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandBatch, DraftEditor, ROOT, catalog, call, createDraft, executeCommands, getToolDefinitions, type Draft } from '@opencut/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveClient } from '../src/live/client.ts';
import { listTools } from '../src/mcp.ts';
import { main } from '../src/cli.ts';
import { describeApi } from '../src/script/api.ts';
import { scriptOnPage } from '../src/script/edit.ts';
import { runScript } from '../src/script/run.ts';

const scene = { playheadMs: 0, selectedClipIds: [], sequenceId: ROOT };
const words = (text: string, from: number) => [...text].map((t, i) => ({ text: t, startMs: from + i * 200, endMs: from + i * 200 + 200 }));
const line = (text: string, startMs: number) => ({ text, startMs, endMs: startMs + text.length * 200, words: words(text, startMs) });
function talk(): Draft {
  const r = executeCommands(createDraft({ id: 'd' }), [
    call('add_asset', { type: 'video', name: '口播.mp4', source: { kind: 'file', key: 'k' }, durationMs: 20_000, width: 1920, height: 1080, hasAudio: true, analysis: { transcript: [line('大家好', 0), line('价格是三千', 2000), line('今天天气不错', 5000), line('价格还能更低', 9000)] } }),
    { name: 'add_clip', params: { assetId: '$0.assetId' } },
  ], catalog);
  if (!r.ok) throw new Error(r.error.message);
  return r.draft;
}
const run = (code: string, draft = talk(), args: unknown = {}) => runScript({ draft, scene, code, args });

describe('逐条推进的批处理', () => {
  it('与一次提交的结果完全相同，失败的一条不留痕迹', () => {
    const draft = talk(), calls = [
      call('add_text', { content: '甲', atMs: 0, durationMs: 1000 }), call('split_clips', { atMs: 3000 }), { name: 'delete_clips', params: { clipIds: ['$0.clipId'] } },
      call('delete_ranges', { ranges: [{ startMs: 1000, endMs: 2000 }] }), call('add_text', { content: '乙', atMs: 500, durationMs: 1000 }),
    ];
    const once = executeCommands(draft, calls, catalog), batch = new CommandBatch(draft, catalog);
    for (const c of calls) { expect(() => batch.run(call('split_clips', { atMs: 999_999 }))).toThrow(); batch.run(c); }
    const stepped = batch.finish();
    expect(once.ok && stepped.ok && stepped.draft).toEqual(once.ok && once.draft);
    expect(stepped.ok && stepped.results).toEqual(once.ok && once.results);
  });
  it('价格文字不会被当成对前面命令的引用', () => {
    const r = executeCommands(createDraft({ id: 'd' }), [call('add_text', { content: '$3.99', atMs: 0 })], catalog);
    expect(r.ok && r.draft.tracks.flatMap((t) => t.clips)[0]).toMatchObject({ text: { content: '$3.99' } });
  });
});

describe('剪辑脚本', () => {
  it('读到的总是最新内容；产生的命令重放后与脚本里看到的一致', async () => {
    const draft = talk(), r = await run(`
      type Hit = { text: string; startMs: number };
      const hits: Hit[] = d.speech().filter((l) => l.text.includes(args.word));
      d.deleteRanges({ ranges: d.speech().filter((l) => l.text.includes('天气')).map(({ startMs, endMs }) => ({ startMs, endMs })) });
      for (const l of d.speech().filter((l) => l.text.includes(args.word))) d.addText({ content: l.text, atMs: l.startMs, durationMs: l.endMs - l.startMs });
      console.log('命中', hits.length);
      return d.clips('text').map((c) => [c.content, c.startMs]);`, draft, { word: '价格' });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.logs).toEqual(['命中 2']);
    const editor = new DraftEditor(draft), done = editor.run(r.calls);
    expect(done.ok).toBe(true);
    const texts = editor.draft.tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [[c.text.content, c.startMs]] : []));
    expect(texts.map((t) => t[0])).toEqual(['价格是三千', '价格还能更低']);
    expect(r.returned).toContain(String(texts[1]![1]));
    expect(editor.history.position).toBe(1);
  }, 30_000);
  it('出错时指出行号和改法，不产生修改', async () => {
    const bad = await run(`const a = 1;\nd.addText({ content: 'x' });\nd.addText({ content: 'y', style: { color: 'red' } });`);
    expect(bad).toMatchObject({ ok: false, error: { line: 3, path: 'params.style.color' } });
    expect(await run('d.addTexts({})')).toMatchObject({ ok: false, error: { hint: expect.stringContaining('addText') } });
    expect(await run('let x: = 1')).toMatchObject({ ok: false });
    expect(await run('d.durationMs = 3')).toMatchObject({ ok: false, error: { message: expect.stringContaining('不能直接') } });
  }, 60_000);
  it('没有网络、模块和进程；绕出内层环境也读不到其他文件、启动不了程序；死循环会被停掉', async () => {
    expect(await run('return [typeof fetch, typeof process, typeof require].join()')).toMatchObject({ returned: 'undefined,undefined,undefined' });
    const escape = (code: string) => run(`const p = d.clips.constructor('return process')(); ${code}`);
    expect(await escape(`return p.getBuiltinModule('fs').readFileSync('${join(tmpdir(), 'x')}', 'utf8')`)).toMatchObject({ ok: false, error: { message: expect.stringContaining('restricted') } });
    expect(await escape(`return p.getBuiltinModule('fs').writeFileSync('${join(import.meta.dirname, 'x')}', '')`)).toMatchObject({ ok: false });
    expect(await escape(`return p.getBuiltinModule('child_process').execSync('id').toString()`)).toMatchObject({ ok: false });
    expect(await escape('return Object.keys(p.env).length')).toMatchObject({ returned: '0' });
    expect(await runScript({ draft: talk(), scene, code: 'while (true);', args: {} }, 2500)).toMatchObject({ ok: false, error: { message: expect.stringContaining('已停止') } });
  }, 60_000);
  it('运行期间用户改过草稿：用最新内容重跑，再提交', async () => {
    const editor = new DraftEditor(talk());
    let begins = 0, base = editor.draft;
    const page: LiveClient = { async call(tool, args = {}) {
      if (tool === 'script_begin') { base = editor.draft; begins++; const content = JSON.stringify({ token: String(begins), draft: base, scene }); if (begins === 1) editor.run([call('delete_ranges', { ranges: [{ startMs: 0, endMs: 1000 }] })]); return { content, isError: false }; }
      if (editor.draft !== base) return { content: '{"ok":false,"conflict":true}', isError: true };
      const r = editor.run(args.calls as never, { label: args.label as string });
      return { content: '{}', isError: !r.ok };
    } };
    const r = await scriptOnPage(page, { code: `const l = d.speech().find((x) => x.text.includes('三千')); d.addText({ content: '价格', atMs: l.startMs });`, label: '标价格' });
    expect(r.isError, r.content).toBe(false);
    expect(r.content).toContain('重跑');
    expect(begins).toBe(2);
    expect(editor.draft.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')!.startMs).toBe(1000);
    expect(editor.history.entries.map((e) => e.label)).toEqual([expect.any(String), '标价格']);
  }, 30_000);
  it('说明里的返回值与实际一致', async () => {
    const r = await run(`
      const out = {};
      out.splitClips = d.splitClips({ atMs: 3000 }); out.addText = d.addText({ content: 'a', atMs: 0 }); out.addTrack = d.addTrack({ type: 'text' }); out.addMarker = d.addMarker({ timeMs: 5 });
      out.duplicateClips = d.duplicateClips({ clipIds: [out.addText.clipId] }); out.addCaptions = d.addCaptions({ captions: [{ startMs: 0, endMs: 500, text: 'x' }, { startMs: 500, endMs: 900, text: 'y' }] });
      out.mergeCaptions = d.mergeCaptions({ clipIds: out.addCaptions.clipIds }); out.deleteRanges = d.deleteRanges({ ranges: [{ startMs: 0, endMs: 100 }] }); out.deleteClips = d.deleteClips({ clipIds: [out.addText.clipId] });
      out.addClip = d.addClip({ assetId: 'music_sunny_ukulele' }); out.setBeats = d.setBeats({ clipId: out.addClip.clipId }); out.addSticker = d.addSticker({ resourceId: d.search('', 'sticker', 1)[0].id, atMs: 0 });
      return JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Object.keys(v)])));`);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    for (const [name, keys] of Object.entries(JSON.parse(r.returned!) as Record<string, string[]>)) {
      const documented = describeApi([name]).match(/→ \{([^\n]*?)\} —/)?.[1];
      for (const key of documented!.replace(/\{.*\}/, '').match(/\w+/g)!.filter((k) => k !== 'number')) expect(keys, name).toContain(key);
    }
  }, 30_000);
  it('每条剪辑命令都有对应函数；三种方式给出的工具不同', () => {
    const count = getToolDefinitions().filter((t) => t.kind === 'command').length;
    expect(describeApi().match(/^d\.\w+ — /gm)).toHaveLength(count);
    expect(describeApi(['d.splitClips', 'nope'])).toMatch(/d\.splitClips\(\{[\s\S]*atMs[\s\S]*没有这些函数：nope/);
    const names = (m: 'code' | 'tools' | 'both') => listTools(m).map((t) => t.name);
    expect(listTools().map((t) => t.name)).toContain('run_script');
    expect(names('tools')).not.toContain('run_script');
    expect(names('code')).toEqual(expect.arrayContaining(['run_script', 'script_api', 'view_frames', 'undo']));
    expect(names('code')).not.toContain('apply_edits');
    expect(names('both')).toEqual(expect.arrayContaining(['run_script', 'apply_edits']));
  });
});

describe('命令行', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'opencut-script-')); });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  it('用脚本修改草稿文件，可撤销', async () => {
    const file = join(dir, 'a.json'), script = join(dir, 's.ts'), io = { out: () => undefined, err: () => undefined, stdin: async () => '' };
    await writeFile(script, `d.addText({ content: args.t })`);
    expect(await main(['new', file], io)).toBe(0);
    expect(await main(['run', file, script, '--args', '{"t":"你好"}', '--label', '加字'], io)).toBe(0);
    expect(await readFile(file, 'utf8')).toContain('你好');
    expect(await main(['undo', file], io)).toBe(0);
    expect(await readFile(file, 'utf8')).not.toContain('你好');
  }, 30_000);
});
