import { isAbsolute, relative, sep } from 'node:path';

/** 打包程序里只用到的部分。Remotion 由用户安装，这里不依赖它的类型 */
type Rule = { use?: unknown; loader?: unknown; oneOf?: unknown; rules?: unknown };
export type Compiler = { options: { module?: { rules?: unknown } }; hooks: Record<'contextModuleFactory' | 'normalModuleFactory', { tap(name: string, fn: (factory: { hooks: { afterResolve: { tap(name: string, fn: (data: Resolved) => void): void } } }) => void): void }> };
export type Resolved = { resource?: unknown; request?: unknown; contextInfo?: { issuer?: string }; createData?: { resource?: string; request?: string } } | false | undefined;

const inside = (root: string, file: string): boolean => { const p = relative(root, file); return p !== '..' && !p.startsWith(`..${sep}`) && !isAbsolute(p); };
/** 打包配置里用到的 loader，如 css-loader */
function loadersIn(rules: unknown): string[] {
  if (typeof rules === 'string') return [rules];
  if (Array.isArray(rules)) return rules.flatMap(loadersIn);
  if (!rules || typeof rules !== 'object') return [];
  const { use, loader, oneOf, rules: more } = rules as Rule;
  return [use, loader, oneOf, more].flatMap(loadersIn);
}
/**
 * 源码只能引用自己的文件、kit 与工作区里装好的包，不能把电脑上别的文件打包进画面。
 * loader 在打包进程里运行，不受浏览器限制，因此只允许打包配置自己用的那几个，也不能另带选项。
 */
export class Fence {
  private readonly roots: string[];
  constructor(roots: string[]) { this.roots = roots; }
  apply(compiler: Compiler): void {
    const loaders = new Set(loadersIn(compiler.options.module?.rules)), own = this.roots[0]!, refuse = (what: string) => { throw new Error(`OPENCUT_FENCE ${what}`); };
    const check = (path: unknown) => {
      if (typeof path !== 'string' || !isAbsolute(path)) { if (typeof path === 'string' && path.startsWith('data:')) return; refuse(String(path)); return; }
      const file = path.split('?')[0]!;
      if (!this.roots.some((r) => inside(r, file))) refuse(file);
    };
    const special = (request: unknown) => { if (typeof request === 'string' && !request.startsWith('data:') && request.includes('!')) refuse('!'); };
    const chain = (request: unknown) => {
      if (typeof request !== 'string' || request.startsWith('data:')) return;
      // 有选项的 loader 写作 路径??编号，编号指向打包配置；别的写法是源码自己加的
      for (const part of request.split('!').slice(0, -1)) { const [path = '', ...options] = part.split('?'); if (path && (!loaders.has(path) || (options.length && options[0] !== ''))) refuse('!'); }
      if (request.includes('!=!')) refuse('!');
    };
    compiler.hooks.normalModuleFactory.tap('opencut', (f) => f.hooks.afterResolve.tap('opencut', (d) => { if (!d) return; if (/\.[jt]sx?$/.test(d.contextInfo?.issuer ?? '') && inside(own, d.contextInfo!.issuer!)) special(d.request); chain(d.createData?.request); check(d.createData?.resource ?? d.resource); }));
    compiler.hooks.contextModuleFactory.tap('opencut', (f) => f.hooks.afterResolve.tap('opencut', (d) => { if (!d) return; special(d.request); for (const r of Array.isArray(d.resource) ? d.resource : [d.resource]) check(r); }));
  }
}
