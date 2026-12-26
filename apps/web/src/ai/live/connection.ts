import type { FromPage, ToPage } from '../../../../../packages/cli/src/live/protocol.ts';
import { embed } from '@/app/embed.ts';
import { editor, editorStore } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { openPanel } from '../ui/panel-store.ts';
import { agentName, liveStore } from './store.ts';
import { handleCall, reportOverdue } from './tools.ts';

const RETRY_MS = 1500, RETRY_MAX_MS = 15_000;
let socket: WebSocket | null = null, attempts = 0;
/** 精简布局不算用户在看的窗口。它只接受选手对自己那份草稿的操作，见 hub.ts */
let activeAtMs = embed ? 1 : Date.now();
const greeted = new Set<string>();

const send = (message: FromPage): void => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
const report = (): void => { const { projectId } = editorStore.getState(); send({ type: 'state', state: { projectId, name: projectId ? editor.draft.name : '', enabled: liveStore.getState().enabled, activeAtMs } }); };

/** 应用不一定由自带的服务器提供（如放在静态网站上），先确认有这个接口再连 */
async function available(): Promise<boolean | null> {
  try { const r = await fetch('/api/live/'); return r.ok && r.headers.get('content-type')?.includes('json') ? true : false; } catch { return null; }
}
async function connect(): Promise<void> {
  const found = await available();
  if (found === false) return;
  if (found === null) { retry(); return; }
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live/socket`);
  socket = ws;
  ws.onopen = () => { attempts = 0; report(); };
  ws.onclose = () => { if (socket !== ws) return; socket = null; liveStore.setState({ info: null }); retry(); };
  ws.onmessage = ({ data }: MessageEvent<string>) => {
    const m = JSON.parse(data) as ToPage;
    if (m.type === 'hello') { liveStore.setState({ info: m.info }); return; }
    if (m.type === 'overdue') { reportOverdue(m.id); return; }
    const { call } = m;
    greet(call.agent);
    void handleCall(call).then((r) => {
      report();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'reply', id: call.id, reply: r } satisfies FromPage));
    });
  };
}
/** 服务重启后自动接上 */
function retry(): void { setTimeout(() => void connect(), Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** attempts++)); }
function greet(agent: string): void {
  if (embed || greeted.has(agent)) return;
  greeted.add(agent);
  toast.info(`${agentName(agent)} 已连接，可以直接编辑这份草稿`, { action: { label: '查看', run: () => openPanel('live') } });
}

export function installLive(): void {
  if (embed === 'view') return;
  const active = () => { if (!embed && document.visibilityState === 'visible') { activeAtMs = Date.now(); report(); } };
  window.addEventListener('focus', active);
  document.addEventListener('visibilitychange', active);
  editorStore.subscribe((s, before) => { if (s.projectId !== before.projectId || s.committed.name !== before.committed.name) report(); });
  liveStore.subscribe((s, before) => { if (s.enabled !== before.enabled) report(); });
  void connect();
}
