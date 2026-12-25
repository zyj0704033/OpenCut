import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, symlink, utimes } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { EditChoice, VersionInfo } from './protocol.ts';

const run = promisify(execFile);
/** 列出最近多少个提交；取出的旧版本保留最近用过的几个 */
const RECENT = 30, KEEP = 6, STALE_MS = 10 * 60_000;
const ALL: EditChoice[] = ['default', 'code', 'tools', 'both'];
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const CLI = 'packages/cli/src/cli.ts', MCP = 'packages/cli/src/mcp.ts';

/** 一个版本的 MCP 服务怎样启动 */
export interface VersionServer { main: string; editChoices: EditChoice[]; /** 支持 mcp --draft */ lockable: boolean }
export interface Versions {
  list(): Promise<VersionInfo[]>;
  /** 版本不存在或太旧时返回 null。旧版本第一次用时从 Git 取出 */
  open(id: string): Promise<VersionServer | null>;
}

export function createVersions(root: string): Versions {
  const base = join(root, '.opencut/versions'), pending = new Map<string, Promise<void>>();
  const git = async (...args: string[]): Promise<string> => (await run('git', ['-C', root, ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout;
  /** 仓库根目录必须就是这里：下载的压缩包可能放在别的仓库里面 */
  const isRepo = async (): Promise<boolean> => { try { return realpathSync(resolve((await git('rev-parse', '--show-toplevel')).trim())) === realpathSync(root); } catch { return false; } };

  /** 哪些提交的 MCP 能操作打开着的网页，以及支持哪些参数 */
  async function inspect(commits: string[]): Promise<Map<string, Omit<VersionServer, 'main'>>> {
    const found = new Map<string, Omit<VersionServer, 'main'>>();
    if (!commits.length) return found;
    // 没有匹配时 git grep 以 1 退出
    const out = await git('grep', '-o', '-E', '-e', 'createLiveClient', '-e', "edit: \\{ type", '-e', "case 'mcp'.*draft: v\\.draft", ...commits, '--', CLI, MCP).catch((e: { code?: unknown }) => { if (e.code === 1) return ''; throw e; });
    const lines = out.split('\n'), has = (commit: string, file: string, text: string) => lines.some((l) => l.startsWith(`${commit}:${file}:${text}`));
    for (const c of commits) if (has(c, MCP, 'createLiveClient')) found.set(c, { editChoices: has(c, CLI, 'edit:') ? ALL : ['default'], lockable: has(c, CLI, 'case') });
    return found;
  }

  /** 没提交的修改每改一次就是一个新版本，成绩不能混在一起 */
  async function fingerprint(): Promise<string> {
    const where = ['--', 'packages', 'apps'], added = (await git('ls-files', '-o', '-z', '--exclude-standard', ...where)).split('\0').filter(Boolean);
    const parts = await Promise.all([git('diff', 'HEAD', '--binary', ...where).catch(() => ''), added.length ? git('hash-object', '--', ...added) : '']);
    return parts.join('') && createHash('sha256').update([...parts, ...added].join('\0')).digest('hex').slice(0, 8);
  }

  async function list(): Promise<VersionInfo[]> {
    const current: VersionInfo = { id: 'current', commit: '', changes: '', names: [], title: '当前代码', dateMs: Date.now(), editChoices: ALL };
    if (!await isRepo()) return [current];
    const FORMAT = '%H%x09%ct%x09%s';
    const [refs, changes, recent] = await Promise.all([
      git('for-each-ref', '--format=%(refname)%09%(objecttype)%09%(objectname)%09%(*objecttype)%09%(*objectname)', 'refs/tags', 'refs/heads', 'refs/remotes'),
      fingerprint(),
      git('log', `-${RECENT}`, `--format=${FORMAT}`).catch(() => ''),
    ]);
    const names = new Map<string, string[]>();
    for (const line of refs.split('\n')) {
      const [ref = '', type, id = '', innerType, inner = ''] = line.split('\t'), commit = type === 'commit' ? id : innerType === 'commit' ? inner : '';
      if (!commit || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
      const known = names.get(commit) ?? [], name = ref.replace(/^refs\/(tags|heads|remotes)\//, '');
      // 远程分支与本地同名分支在同一处时只写一次
      if (!ref.startsWith('refs/remotes/') || !known.includes(name.replace(/^[^/]+\//, ''))) known.push(name);
      names.set(commit, known);
    }
    const rest = names.size ? await git('log', '--no-walk=unsorted', `--format=${FORMAT}`, ...names.keys()) : '';
    const commits = new Map([...recent.split('\n'), ...rest.split('\n')].filter(Boolean).map((l) => { const [id = '', time, ...title] = l.split('\t'); return [id, { title: title.join('\t'), dateMs: Number(time) * 1000 }] as const; }));
    const usable = await inspect([...commits.keys()]), head = recent.split('\t')[0] ?? '';
    const versions = [...commits].flatMap(([id, c]): VersionInfo[] => { const u = usable.get(id); return u ? [{ id, commit: id, changes: '', names: names.get(id) ?? [], ...c, editChoices: u.editChoices }] : []; });
    return [{ ...current, ...commits.get(head), commit: head, changes, names: names.get(head) ?? [] }, ...versions.sort((a, b) => b.dateMs - a.dateMs)];
  }

  /** 只保留最近用过的几个，并清掉中途退出留下的半成品 */
  async function prune(): Promise<void> {
    const entries = await Promise.all((await readdir(base)).map(async (name) => ({ name, at: (await stat(join(base, name)).catch(() => null))?.mtimeMs ?? 0 })));
    const old = entries.filter((e) => COMMIT.test(e.name)).sort((a, b) => b.at - a.at).slice(KEEP), broken = entries.filter((e) => e.name.includes('.tmp-'));
    await Promise.all([...old, ...broken].filter((e) => Date.now() - e.at > STALE_MS).map((e) => rm(join(base, e.name), { recursive: true, force: true })));
  }

  async function extract(commit: string): Promise<void> {
    const target = join(base, commit), now = new Date();
    if (!existsSync(target)) {
      const part = `${target}.tmp-${randomUUID()}`, tar = `${part}.tar`;
      try {
        await mkdir(join(part, 'node_modules/@opencut'), { recursive: true });
        await git('archive', '--format=tar', '-o', tar, commit, '--', 'packages', ':(exclude,glob)packages/*/test/**');
        await run('tar', ['-xf', tar, '-C', part]);
        // 用它自己那一版的 core；其余依赖向上找到仓库的 node_modules
        for (const name of ['core', 'cli']) await symlink(process.platform === 'win32' ? join(target, 'packages', name) : `../../packages/${name}`, join(part, 'node_modules/@opencut', name), 'junction');
        // 别的进程可能同时取出了同一版
        await rename(part, target).catch((e: Error) => { if (!existsSync(target)) throw e; });
      } finally { await Promise.all([rm(tar, { force: true }), rm(part, { recursive: true, force: true })]); }
    }
    await utimes(target, now, now);
    await prune().catch(() => undefined);
  }

  return {
    list,
    async open(id) {
      if (id === 'current') return { main: join(root, 'packages/cli/src/main.ts'), editChoices: ALL, lockable: true };
      if (!COMMIT.test(id) || !await isRepo() || (await git('cat-file', '-t', id).catch(() => '')).trim() !== 'commit') return null;
      const found = (await inspect([id])).get(id);
      if (!found) return null;
      const work = pending.get(id) ?? extract(id).finally(() => pending.delete(id));
      pending.set(id, work);
      await work;
      return { ...found, main: join(base, id, 'packages/cli/src/main.ts') };
    },
  };
}
