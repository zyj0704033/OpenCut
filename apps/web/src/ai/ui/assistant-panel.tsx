import { ArrowRight, ArrowUp, Bot, Check, ChevronRight, Circle, CircleAlert, CircleDashed, Clock, Eye, EyeOff, Image as ImageIcon, Info, MousePointer2, Plug, RotateCw, Settings2, Sparkles, Square, SquarePen, Undo2, WandSparkles, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatSeconds, formatTimecode } from '@opencut/core';
import { seekTimeline } from '@/app/seek.ts';
import { ArenaTab } from '@/arena/ui/index.ts';
import { clearSelection, playbackStore, selectClips, uiStore, useEditor, useSelectedClips } from '@/store';
import { Button, IconButton, Spinner, Tabs } from '@/ui';
import { GROUP_LABELS, type ReviewGroup } from '../assistant/review.ts';
import { smartTools } from '../features/index.ts';
import { retry, applyProposal, assistantStore, discardProposal, resetChat, revertProposal, send, showPreview, stop, type ChatItem, type Proposal } from '../assistant/store.ts';
import { aiSettings, isConnected } from '../settings.ts';
import { InlineJob } from './job-indicator.tsx';
import { LiveTab } from './live-tab.tsx';
import { Markdown } from './markdown.tsx';
import { openAiSettings } from './settings-dialog.tsx';
import { ToolsTab } from './tools-tab.tsx';
import { SpeechEditor } from './speech-editor.tsx';
import { panelStore } from './panel-store.ts';
import { WorkflowCards } from './workflow-cards.tsx';
import css from './ai.module.css';

export function AssistantPanel() {
  const tab = panelStore((s) => s.tab), speechClip = panelStore((s) => s.speechClip), hasChat = assistantStore((s) => s.items.length > 0);
  return (
    <div className={css.panel}>
      <div className={css.head}>
        <Tabs value={tab} tabs={[{ id: 'chat', title: 'AI 助手' }, { id: 'tools', title: '智能工具' }, { id: 'live', title: '本地 Agent' }, { id: 'arena', title: '评测' }]} onChange={(t) => panelStore.setState({ tab: t })} />
        <div>
          {tab === 'chat' && hasChat && <IconButton icon={SquarePen} label="新对话" size="s" onClick={resetChat} />}
          <IconButton icon={Settings2} label="AI 设置" size="s" onClick={openAiSettings} />
          <IconButton icon={X} label="关闭" size="s" onClick={() => uiStore.getState().set({ sidePanel: null })} />
        </div>
      </div>
      {tab === 'chat' ? <Chat /> : tab === 'live' ? <LiveTab /> : tab === 'arena' ? <ArenaTab /> : speechClip ? <SpeechEditor key={speechClip} clipId={speechClip} /> : <ToolsTab />}
    </div>
  );
}

const FLOW_TITLES = smartTools.filter((t) => t.workflow).map((t) => t.title);
const IDEAS = ['给视频配上字幕，重点词用黄色', '只留下最有意思的部分，控制在一分钟内', '改成竖屏，让人物始终在画面中间', '让标题跟着画面里的人走'];
function Chat() {
  const items = assistantStore((s) => s.items), thinking = assistantStore((s) => s.thinking), running = assistantStore((s) => s.running);
  const connected = aiSettings((s) => isConnected(s.connection));
  const list = useRef<HTMLDivElement>(null), stick = useRef(true);
  useLayoutEffect(() => { const el = list.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [items, thinking]);
  return (
    <>
      <div ref={list} className={css.chat} role="log" aria-label="对话" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {!items.length && (
          <div className={css.welcome}>
            <span className={css.orb}><Sparkles size={22} /></span>
            <h2>说出你想要的效果</h2>
            <p>我会看懂时间线和画面，直接动手剪辑。改动先预览，满意再应用，随时能撤销。</p>
            {connected ? <div className={css.ideas}>{IDEAS.map((t) => <button key={t} type="button" onClick={() => void send(t)}>{t}<ChevronRight size={13} /></button>)}</div>
              : <><Button variant="primary" icon={Plug} onClick={openAiSettings}>连接大模型</Button><small>支持 DeepSeek、Claude、OpenAI、通义千问、Kimi、Ollama</small></>}
            <h4><span>{connected ? '或者一键成片' : '不连接也能一键成片'}</span></h4>
            <WorkflowCards />
          </div>
        )}
        {items.map((i) => <Item key={i.id} item={i} />)}
        {running && thinking && <div className={css.thinking}><i /><i /><i /></div>}
      </div>
      <Composer connected={connected} running={running} />
    </>
  );
}

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user': return <div className={css.user}>{item.picture && <img src={item.picture} alt="附上的当前画面" />}{item.text}</div>;
    case 'notice': return <div className={css.step} data-state="notice"><Info size={12} /><span>{item.text}</span></div>;
    case 'plan': return <PlanCard steps={item.steps} />;
    case 'assistant': return <div className={css.assistant} data-streaming={item.streaming || undefined}><Markdown text={item.text} /></div>;
    case 'error': return <div className={css.failure} role="alert"><CircleAlert size={13} /><span>{item.text}</span>{item.retry && <Retry id={item.id} text={item.retry} />}</div>;
    case 'tool': return <><div className={css.step} data-state={item.state}>{item.state === 'running' ? <Spinner /> : item.state === 'ok' ? <Check size={12} /> : item.state === 'skipped' ? <CircleDashed size={12} /> : <Undo2 size={12} />}<span>{item.title}</span><em>{item.state === 'error' ? `${item.note}，调整后重试` : item.note}</em></div>{item.state === 'running' && <InlineJob titles={[item.title, ...FLOW_TITLES]} />}</>;
    case 'proposal': return <ProposalCard id={item.id} proposal={item.proposal} />;
  }
}

function Retry({ id, text }: { id: number; text: string }) {
  const running = assistantStore((s) => s.running);
  return <button type="button" disabled={running} onClick={() => retry(id)}><RotateCw size={11} />{text === '继续' ? '继续' : '重试'}</button>;
}
const STATUS = { todo: Circle, doing: ArrowRight, done: Check, skipped: X } as const;
function PlanCard({ steps }: { steps: Extract<ChatItem, { kind: 'plan' }>['steps'] }) {
  return (
    <section className={css.plan} aria-label="计划">
      <h3>计划<em>{steps.filter((s) => s.status === 'done').length}/{steps.length}</em></h3>
      <ol>{steps.map((s, i) => { const Icon = STATUS[s.status]; return <li key={i} data-status={s.status}><Icon size={12} strokeWidth={2.4} />{s.title}</li>; })}</ol>
    </section>
  );
}

const SHOWN = 6;
function ProposalCard({ id, proposal: p }: { id: number; proposal: Proposal }) {
  const [open, setOpen] = useState(false);
  const previewing = assistantStore((s) => s.previewing), running = assistantStore((s) => s.running);
  const { before, after, items } = p.review, long = items.length > SHOWN + 2, shown = open || !long ? items : items.slice(0, SHOWN), live = p.status === 'pending' || p.status === 'applied';
  const go = (timeMs: number, clipId: string | null) => { if (p.status === 'pending' && !previewing) showPreview(true); if (clipId && p.status === 'applied') selectClips([clipId]); void seekTimeline(timeMs); };
  const groups = (Object.keys(GROUP_LABELS) as ReviewGroup[]).map((g) => [g, shown.filter((i) => i.group === g)] as const).filter(([, list]) => list.length);
  return (
    <section className={css.proposal} data-status={p.status} aria-label="修改方案">
      <header><WandSparkles size={14} /><h3>{p.label}</h3>
        {p.status === 'pending' && <button type="button" className={css.eye} aria-pressed={previewing} onClick={() => showPreview(!previewing)}>{previewing ? <><Eye size={12} />预览中</> : <><EyeOff size={12} />原片</>}</button>}</header>
      <dl className={css.stats}>
        <div><dt>时长</dt><dd>{Math.abs(before.durationMs - after.durationMs) > 20 ? <><s>{formatSeconds(before.durationMs)}</s><ArrowRight size={10} />{formatSeconds(after.durationMs)}</> : formatSeconds(after.durationMs)}</dd></div>
        <div><dt>片段</dt><dd>{before.clips !== after.clips ? <><s>{before.clips}</s><ArrowRight size={10} />{after.clips}</> : after.clips}</dd></div>
      </dl>
      {p.shots.length > 0 && <div className={css.shots}>{p.shots.map((s) => <button key={s.timeMs} type="button" disabled={!live} aria-label={`查看 ${formatSeconds(s.timeMs)} 处`} onClick={() => go(s.timeMs, null)}><img src={s.url} alt="" /><span>{formatSeconds(s.timeMs)}</span></button>)}</div>}
      <div className={css.changes}>{groups.map(([g, list]) => (
        <div key={g}><h4>{GROUP_LABELS[g]}</h4><ul>{list.map((c, i) => <li key={i} data-kind={c.kind}>{c.timeMs !== null && live ? <button type="button" onClick={() => go(c.timeMs!, c.clipId)}>{c.text}{c.timeMs > 0 && <em>{formatSeconds(c.timeMs)}</em>}</button> : c.text}</li>)}</ul></div>
      ))}</div>
      {long && <button type="button" className={css.more} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起' : `查看全部 ${items.length} 项`}</button>}
      {p.status === 'pending' && <footer><Button size="s" variant="ghost" disabled={running} onClick={discardProposal}>放弃</Button><Button size="s" variant="primary" icon={Check} disabled={running} onClick={applyProposal}>应用</Button></footer>}
      {p.status === 'applied' && <footer><span><Check size={12} />已应用</span>{p.historyId !== null && <Button size="s" variant="ghost" icon={Undo2} onClick={() => void revertProposal(id)}>撤销此次修改</Button>}</footer>}
      {p.status === 'reverted' && <footer><span>已撤销</span></footer>}
      {p.status === 'discarded' && <footer><span>已放弃</span></footer>}
    </section>
  );
}

/** 助手此刻知道的现场：选中的片段、播放头、当前画面 */
function Scene() {
  const selected = useSelectedClips(), fps = useEditor((s) => s.draft.canvas.fps), empty = useEditor((s) => !s.draft.tracks.some((t) => t.clips.length)), on = aiSettings((s) => s.sendFrame);
  const time = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const show = (ms: number) => { if (time.current) time.current.textContent = formatTimecode(ms, fps); };
    show(playbackStore.getState().timeMs);
    return playbackStore.subscribe((s) => show(s.timeMs));
  }, [fps, empty]);
  if (empty) return null;
  return (
    <div className={css.scene}>
      {selected.length > 0 && <span><MousePointer2 size={11} />选中 {selected.length} 个<button type="button" aria-label="取消选择" onClick={clearSelection}><X size={10} /></button></span>}
      <span><Clock size={11} /><span ref={time} /></span>
      <button type="button" aria-pressed={on} title={on ? '提问时附上播放头处的画面，点击关闭' : '点击后，提问时附上播放头处的画面'} onClick={() => aiSettings.getState().set({ sendFrame: !on })}><ImageIcon size={11} />当前画面</button>
    </div>
  );
}

function Composer({ connected, running }: { connected: boolean; running: boolean }) {
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const selected = useEditor((s) => s.selectedClipIds.length);
  const model = aiSettings((s) => s.connection.model);
  const focusAt = panelStore((s) => s.focusAt);
  // 只在用户主动打开面板时聚焦；随草稿一起恢复的面板不抢快捷键
  useEffect(() => { if (!focusAt) return; input.current?.focus(); panelStore.setState({ focusAt: 0 }); }, [focusAt]);
  useLayoutEffect(() => { const el = input.current!; el.style.height = 'auto'; el.style.height = `${Math.min(160, el.scrollHeight)}px`; }, [text]);
  const submit = () => { if (!connected) { openAiSettings(); return; } if (running || !text.trim()) return; void send(text); setText(''); };
  return (
    <div className={css.composer}>
      <Scene />
      <textarea ref={input} rows={1} value={text} aria-label="对助手说" placeholder={selected ? `对选中的 ${selected} 个片段做什么？` : '描述想要的效果…'} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } if (e.key === 'Escape') e.currentTarget.blur(); }} />
      <div>
        <button type="button" className={css.model} onClick={openAiSettings}><Bot size={12} />{connected ? model : '未连接'}</button>
        {running ? <button type="button" className={css.send} data-stop aria-label="停止" onClick={stop}><Square size={11} fill="currentColor" /></button>
          : <button type="button" className={css.send} aria-label="发送" disabled={connected && !text.trim()} onClick={submit}><ArrowUp size={15} /></button>}
      </div>
    </div>
  );
}
