import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { copyFile, cp, lstat, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { frozenId, type EditChoice, type VersionInfo } from './protocol.ts';

const run = promisify(execFile);
/** 列出最近多少个提交；取出的旧版本保留最近用过的几个 */
const RECENT = 30, KEEP = 6, STALE_MS = 30 * 60_000, MAX_HASHED = 8 * 1024 * 1024;
const ALL: EditChoice[] = ['default', 'code', 'tools', 'both'];
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** 存下的一份带有未提交修改的代码：提交号加修改的指纹 */
const FROZEN = /^[0-9a-f]{40}([0-9a-f]{24})?\+[0-9a-f]{8}$/;
const CLI = 'packages/cli/src/cli.ts', MCP = 'packages/cli/src/mcp.ts';

/** 一个版本的 MCP 服务怎样启动 */
export interface VersionServer { main: string; editChoices: EditChoice[]; /** mcp --draft 锁得住；其余的由 lock.ts 锁定 */ lockable: boolean }
export interface Versions {
  list(): Promise<VersionInfo[]>;
  /** 版本不存在或太旧时返回 null。旧版本第一次用时从 Git 取出 */
  open(id: string): Promise<VersionServer | null>;
  /** 把此刻的代码存成固定的一份并返回它的信息，之后再改代码不影响已经开始的评测 */
  freeze(): Promise<VersionInfo>;
}

export function createVersions(root: string): Versions {
  const base = join(root, '.opencut/versions'), pending = new Map<string, Promise<void>>();
  const git = async (...args: string[]): Promise<string> => (await run('git', ['-C', root, ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout;
  /** 仓库根目录必须就是这里：下载的压缩包可能放在别的仓库里面 */
  const isRepo = async (): Promise<boolean> => { try { return realpathSync(resolve((await git('rev-parse', '--show-toplevel')).trim())) === realpathSync(root); } catch { return false; } };

  /** 哪些提交的 MCP 能操作打开着的网页，以及支持哪些编辑方式 */
  async function inspect(commits: string[]): Promise<Map<string, EditChoice[]>> {
    const found = new Map<string, EditChoice[]>();
    if (!commits.length) return found;
    // 没有匹配时 git grep 以 1 退出
    const out = await git('grep', '-o', '-E', '-e', 'createLiveClient', '-e', "edit: \\{ type", ...commits, '--', CLI, MCP).catch((e: { code?: unknown }) => { if (e.code === 1) return ''; throw e; });
    const lines = out.split('\n'), has = (commit: string, file: string, text: string) => lines.some((l) => l.startsWith(`${commit}:${file}:${text}`));
    for (const c of commits) if (has(c, MCP, 'createLiveClient')) found.set(c, has(c, CLI, 'edit:') ? ALL : ['default']);
    return found;
  }

  const listed = async (...args: string[]): Promise<string[]> => (await git('ls-files', '-z', '--exclude-standard', ...args)).split('\0').filter(Boolean);
  /** 新文件的内容。链接、嵌套的仓库、读不到的和很大的文件，用修改时间代替 */
  async function contentOf(path: string): Promise<string> {
    const info = await lstat(path).catch(() => null), text = info?.isFile() && info.size <= MAX_HASHED ? await readFile(path).catch(() => null) : null;
    return text ? createHash('sha256').update(text).digest('hex') : `${info?.size} ${info?.mtimeMs}`;
  }
  /** 没提交的修改每改一次就是一个新版本，成绩不能混在一起 */
  async function fingerprint(): Promise<string> {
    const where = ['--', 'packages', 'apps'], [diff, added] = await Promise.all([git('diff', 'HEAD', '--binary', ...where).catch(() => ''), listed('-o', ...where)]), parts = [diff];
    for (const path of added) parts.push(path, await contentOf(join(root, path)));
    return diff || added.length ? createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 8) : '';
  }

  async function list(): Promise<VersionInfo[]> {
    const current: VersionInfo = { id: 'current', commit: '', changes: '', names: [], tagged: false, before: [], title: '当前代码', dateMs: Date.now(), editChoices: ALL };
    if (!await isRepo()) return [current];
    const FORMAT = '%H%x09%ct%x09%s';
    const [refs, changes, recent] = await Promise.all([
      git('for-each-ref', '--format=%(refname)%09%(objecttype)%09%(objectname)%09%(*objecttype)%09%(*objectname)', 'refs/tags', 'refs/heads', 'refs/remotes'),
      fingerprint(),
      git('log', `-${RECENT}`, `--format=${FORMAT}`).catch(() => ''),
    ]);
    const names = new Map<string, string[]>(), tagged = new Set<string>();
    for (const line of refs.split('\n')) {
      const [ref = '', type, id = '', innerType, inner = ''] = line.split('\t'), commit = type === 'commit' ? id : innerType === 'commit' ? inner : '';
      if (!commit || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
      const known = names.get(commit) ?? [], name = ref.replace(/^refs\/(tags|heads|remotes)\//, '');
      // 远程分支与本地同名分支在同一处时只写一次
      if (!ref.startsWith('refs/remotes/') || !known.includes(name.replace(/^[^/]+\//, ''))) known.push(name);
      names.set(commit, known);
      if (ref.startsWith('refs/tags/')) tagged.add(commit);
    }
    const rest = names.size ? await git('log', '--no-walk=unsorted', `--format=${FORMAT}`, ...names.keys()) : '';
    const commits = new Map([...recent.split('\n'), ...rest.split('\n')].filter(Boolean).map((l) => { const [id = '', time, ...title] = l.split('\t'); return [id, { title: title.join('\t'), dateMs: Number(time) * 1000 }] as const; }));
    const usable = await inspect([...commits.keys()]), head = recent.split('\t')[0] ?? '';
    const versions = [...commits].filter(([id]) => usable.has(id)).sort(([, a], [, b]) => b.dateMs - a.dateMs);
    // 从最早的提交往后推：每个提交的历史 = 各个上级自己加上它们的历史。用二进制位表示列表里的版本
    const bits = new Map(versions.map(([id], i) => [id, 1n << BigInt(i)])), history = new Map<string, bigint>();
    for (const line of head ? (await git('rev-list', '--topo-order', '--reverse', '--parents', head, ...bits.keys())).split('\n') : []) { const [id = '', ...parents] = line.split(' '); history.set(id, parents.reduce((all, p) => all | (history.get(p) ?? 0n) | (bits.get(p) ?? 0n), 0n)); }
    const info = (id: string) => ({ commit: id, names: names.get(id) ?? [], tagged: tagged.has(id), before: versions.flatMap(([v]) => ((history.get(id) ?? 0n) & bits.get(v)! ? [v] : [])), ...commits.get(id) });
    return [{ ...current, ...info(head), changes }, ...versions.map(([id, c]): VersionInfo => ({ ...info(id), ...c, id, changes: '', editChoices: usable.get(id)! }))];
  }

  /** 只保留最近用过的几个，并清掉中途退出留下的半成品 */
  async function prune(): Promise<void> {
    const entries = await Promise.all((await readdir(base)).map(async (name) => ({ name, at: (await stat(join(base, name)).catch(() => null))?.mtimeMs ?? 0 })));
    const old = entries.filter((e) => COMMIT.test(e.name) || FROZEN.test(e.name)).sort((a, b) => b.at - a.at).slice(KEEP), broken = entries.filter((e) => e.name.includes('.tmp-'));
    await Promise.all([...old, ...broken].filter((e) => Date.now() - e.at > STALE_MS).map((e) => rm(join(base, e.name), { recursive: true, force: true })));
  }

  const dependencies = async (dir: string): Promise<string[]> => Object.keys((JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}')) as { dependencies?: object }).dependencies ?? {});
  /** 运行脚本的进程只能读它那一版自己的目录，所以 core 的依赖要有一份真实的文件在里面，链接不行 */
  async function vendor(target: string): Promise<void> {
    const names = new Set(await dependencies(join(target, 'packages/core')));
    // 遍历途中加入的也会轮到
    for (const name of names) {
      const from = join(root, 'node_modules', name), to = join(target, 'node_modules', name), part = `${to}.tmp-${randomUUID()}`;
      for (const d of await dependencies(from)) names.add(d);
      if (existsSync(to) || !existsSync(from)) continue;
      try {
        await cp(from, part, { recursive: true, dereference: true, filter: (path) => !/\.([cm]?ts|map|md)$/.test(path) });
        await rename(part, to).catch((e: Error) => { if (!existsSync(to)) throw e; });
      } finally { await rm(part, { recursive: true, force: true }); }
    }
  }
  /** 取出一份代码，已经有了就沿用。fill 把 packages 放进给它的目录 */
  async function place(id: string, fill: (part: string) => Promise<void>): Promise<void> {
    const target = join(base, id), now = new Date();
    if (!existsSync(target)) {
      const part = `${target}.tmp-${randomUUID()}`;
      try {
        await mkdir(join(part, 'node_modules/@opencut'), { recursive: true });
        await fill(part);
        // 用它自己那一版的 core；其余依赖向上找到仓库的 node_modules
        for (const name of ['core', 'cli']) await symlink(process.platform === 'win32' ? join(target, 'packages', name) : `../../packages/${name}`, join(part, 'node_modules/@opencut', name), 'junction');
        // 别的进程可能同时取出了同一版
        await rename(part, target).catch((e: Error) => { if (!existsSync(target)) throw e; });
      } finally { await rm(part, { recursive: true, force: true }); }
    }
    await vendor(target);
    await utimes(target, now, now);
    await prune().catch(() => undefined);
  }
  const extract = (commit: string): Promise<void> => place(commit, async (part) => {
    const tar = `${part}.tar`;
    try {
      await git('archive', '--format=tar', '-o', tar, commit, '--', 'packages', ':(exclude,glob)packages/*/test/**');
      await run('tar', ['-xf', tar, '-C', part]);
    } finally { await rm(tar, { force: true }); }
  });
  const copyCurrent = (id: string): Promise<void> => place(id, async (part) => {
    for (const path of await listed('-c', '-o', '--', 'packages', ':(exclude,glob)packages/*/test/**')) {
      // 已经删掉的和链接不必带上
      if (!(await lstat(join(root, path)).catch(() => null))?.isFile()) continue;
      await mkdir(dirname(join(part, path)), { recursive: true });
      await copyFile(join(root, path), join(part, path));
    }
  });
  /** 同一版同时只准备一次 */
  const once = async (id: string, prepare: (id: string) => Promise<void>): Promise<void> => {
    const work = pending.get(id) ?? prepare(id).finally(() => pending.delete(id));
    pending.set(id, work);
    await work;
  };

  return {
    list,
    async open(id) {
      if (id === 'current') return { main: join(root, 'packages/cli/src/main.ts'), editChoices: ALL, lockable: true };
      const main = join(base, id, 'packages/cli/src/main.ts');
      if (FROZEN.test(id)) { if (!existsSync(main)) return null; const now = new Date(); await utimes(join(base, id), now, now); return { main, editChoices: ALL, lockable: true }; }
      if (!COMMIT.test(id) || !await isRepo() || (await git('cat-file', '-t', id).catch(() => '')).trim() !== 'commit') return null;
      const editChoices = (await inspect([id])).get(id);
      if (!editChoices) return null;
      await once(id, extract);
      return { main, editChoices, lockable: false };
    },
    async freeze() {
      for (let i = 0; i < 3; i++) {
        const info = (await list())[0]!, id = frozenId(info);
        // 没有修改时就是那个提交，用到时再取出
        if (!info.changes) return info;
        await once(id, copyCurrent);
        if (await fingerprint() === info.changes) return info;
        // 复制途中又改了，这一份名不副实
        await rm(join(base, id), { recursive: true, force: true });
      }
      throw new Error('代码一直在变，请等修改告一段落再开始');
    },
  };
}
