/**
 * 一份草稿同一时间只在一个窗口里编辑：用浏览器锁保证，另一个窗口打开时可以接手，这边先保存再让出。
 * 锁随页面关闭自动释放，不会留下「已被占用」的死锁。
 */
const PREFIX = 'opencut:', lockOf = (id: string): string => `${PREFIX}${id}`;
/** 刷新页面时，旧页面的锁可能稍晚才释放 */
const RELOAD_MS = 700, HANDOVER_MS = 8000;

type Message = { type: 'takeover' | 'refused'; id: string };
export interface OwnerHooks {
  /** 另一个窗口要接手：保存并离开草稿；没能保存则返回 false 拒绝 */
  yield(id: string): Promise<boolean>;
  /** 锁被强行拿走（本窗口长时间没有响应）：不能再写入 */
  lost(id: string): void;
}
interface Held { id: string; release(): void; /** 浏览器真正释放锁之后完成 */ released: Promise<void> }

let held: Held | null = null, hooks: OwnerHooks | null = null, channel: BroadcastChannel | null = null;

function request(id: string, options: LockOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const mine: Held = { id, release: () => undefined, released: Promise.resolve() };
    let granted = false;
    mine.released = navigator.locks.request(lockOf(id), options, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      granted = true; held = mine;
      return new Promise<void>((release) => { mine.release = release; resolve(true); });
    }).then(() => undefined, () => {
      // 没等到锁，或拿到之后被强行拿走
      resolve(false);
      if (granted && held === mine) { held = null; hooks?.lost(id); }
    });
  });
}

export const owns = (id: string): boolean => held?.id === id;
export async function releaseDraft(): Promise<void> {
  const h = held;
  if (!h) return;
  held = null;
  h.release();
  await h.released;
}
/** 取得草稿的编辑权。被另一个窗口占用时，经 ask 同意后请对方保存并让出 */
export async function ownDraft(id: string, ask: () => Promise<boolean>): Promise<'ok' | 'cancelled' | 'refused'> {
  if (owns(id)) return 'ok';
  await releaseDraft();
  if (await request(id, { ifAvailable: true }) || await request(id, { signal: AbortSignal.timeout(RELOAD_MS) })) return 'ok';
  if (!(await ask())) return 'cancelled';
  let refuse: (r: 'refused') => void = () => undefined;
  const refused = new Promise<'refused'>((r) => { refuse = r; }), listen = ({ data }: MessageEvent<Message>) => { if (data.type === 'refused' && data.id === id) refuse('refused'); };
  channel?.addEventListener('message', listen);
  const giveUp = new AbortController(), got = request(id, { signal: AbortSignal.any([giveUp.signal, AbortSignal.timeout(HANDOVER_MS)]) });
  channel?.postMessage({ type: 'takeover', id } satisfies Message);
  const first = await Promise.race([got, refused]);
  channel?.removeEventListener('message', listen);
  if (first === 'refused') { giveUp.abort(); return 'refused'; }
  // 对方窗口没有响应（休眠或卡死）：直接接管，它醒来后会发现锁已不在，不再写入
  return first || await request(id, { steal: true }) ? 'ok' : 'cancelled';
}
export function installOwnership(next: OwnerHooks): void {
  hooks = next;
  channel = new BroadcastChannel('opencut-drafts');
  channel.addEventListener('message', ({ data }: MessageEvent<Message>) => {
    if (data.type !== 'takeover' || !owns(data.id)) return;
    void next.yield(data.id).then((ok) => { if (!ok) channel!.postMessage({ type: 'refused', id: data.id } satisfies Message); });
  });
}
/** 正在某个窗口（含本窗口）里编辑的草稿 */
export async function openDrafts(): Promise<Set<string>> {
  const { held: locks = [] } = await navigator.locks.query();
  return new Set(locks.flatMap((l) => (l.name?.startsWith(PREFIX) ? [l.name.slice(PREFIX.length)] : [])));
}
