import { ArrowUp, Bot, Check, ChevronRight, CircleAlert, Eye, EyeOff, Plug, Settings2, Sparkles, Square, SquarePen, Undo2, WandSparkles, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { uiStore, useEditor } from '@/store';
import { Button, IconButton, Spinner, Tabs } from '@/ui';
import { applyProposal, assistantStore, discardProposal, resetChat, revertProposal, send, showPreview, stop, type ChatItem, type Proposal } from '../assistant/store.ts';
import { aiSettings, isConnected } from '../settings.ts';
import { InlineJob } from './job-indicator.tsx';
import { Markdown } from './markdown.tsx';
import { openAiSettings } from './settings-dialog.tsx';
import { ToolsTab } from './tools-tab.tsx';
import { SpeechEditor } from './speech-editor.tsx';
import { panelStore } from './panel-store.ts';
import css from './ai.module.css';

export function AssistantPanel() {
  const tab = panelStore((s) => s.tab), speechClip = panelStore((s) => s.speechClip), hasChat = assistantStore((s) => s.items.length > 0);
  return (
    <div className={css.panel}>
      <div className={css.head}>
        <Tabs value={tab} tabs={[{ id: 'chat', title: 'AI 助手' }, { id: 'tools', title: '智能工具' }]} onChange={(t) => panelStore.setState({ tab: t })} />
        <div>
          {tab === 'chat' && hasChat && <IconButton icon={SquarePen} label="新对话" size="s" onClick={resetChat} />}
          <IconButton icon={Settings2} label="AI 设置" size="s" onClick={openAiSettings} />
          <IconButton icon={X} label="关闭" size="s" onClick={() => uiStore.getState().set({ sidePanel: null })} />
        </div>
      </div>
      {tab === 'chat' ? <Chat /> : speechClip ? <SpeechEditor key={speechClip} clipId={speechClip} /> : <ToolsTab />}
    </div>
  );
}

const IDEAS = ['给视频配上字幕，重点词用黄色', '剪掉停顿和废话，节奏紧凑一些', '改成竖屏，让人物始终在画面中间', '加一个片头标题，再给每个衔接处加上转场'];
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
            <p>我会看懂时间线，直接动手剪辑。改动先在播放器里预览，满意再应用，随时能撤销。</p>
            {connected ? <div className={css.ideas}>{IDEAS.map((t) => <button key={t} type="button" onClick={() => void send(t)}>{t}<ChevronRight size={13} /></button>)}</div>
              : <><Button variant="primary" icon={Plug} onClick={openAiSettings}>连接大模型</Button><small>支持 DeepSeek、Claude、OpenAI、通义千问、Kimi、Ollama<br />不连接也能用<button type="button" onClick={() => panelStore.setState({ tab: 'tools' })}>智能工具</button>。</small></>}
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
    case 'user': return <div className={css.user}>{item.text}</div>;
    case 'assistant': return <div className={css.assistant} data-streaming={item.streaming || undefined}><Markdown text={item.text} /></div>;
    case 'error': return <div className={css.failure} role="alert"><CircleAlert size={13} />{item.text}</div>;
    case 'tool': return <><div className={css.step} data-state={item.state}>{item.state === 'running' ? <Spinner /> : item.state === 'ok' ? <Check size={12} /> : <Undo2 size={12} />}<span>{item.title}</span><em>{item.state === 'error' ? `${item.note}，调整后重试` : item.note}</em></div>{item.state === 'running' && <InlineJob titles={[item.title]} />}</>;
    case 'proposal': return <ProposalCard id={item.id} proposal={item.proposal} />;
  }
}

const KIND = { added: '新增', changed: '修改', removed: '删除' } as const;
function ProposalCard({ id, proposal: p }: { id: number; proposal: Proposal }) {
  const [open, setOpen] = useState(false);
  const previewing = assistantStore((s) => s.previewing), running = assistantStore((s) => s.running);
  // 新素材、轨道等附带变化放在后面，先看片段
  const list = [...p.changes].sort((a, b) => Number(a.entity !== 'clip') - Number(b.entity !== 'clip')), shown = open ? list : list.slice(0, 4);
  const count = (kind: keyof typeof KIND) => p.changes.filter((c) => c.kind === kind).length;
  return (
    <section className={css.proposal} data-status={p.status} aria-label="修改方案">
      <header><WandSparkles size={14} /><h3>{p.label}</h3>
        {p.status === 'pending' && <button type="button" className={css.eye} aria-pressed={previewing} onClick={() => showPreview(!previewing)}>{previewing ? <><Eye size={12} />预览中</> : <><EyeOff size={12} />原片</>}</button>}</header>
      <div className={css.counts}>{(['added', 'changed', 'removed'] as const).map((k) => count(k) > 0 && <span key={k} data-kind={k}>{KIND[k]} {count(k)}</span>)}</div>
      <ul>{shown.map((c, i) => <li key={`${c.id}-${i}`} data-kind={c.kind}>{c.summary ?? c.text}</li>)}</ul>
      {list.length > 4 && <button type="button" className={css.more} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起' : `查看全部 ${list.length} 处变化`}</button>}
      {p.status === 'pending' && <footer><Button size="s" variant="ghost" disabled={running} onClick={discardProposal}>放弃</Button><Button size="s" variant="primary" icon={Check} disabled={running} onClick={applyProposal}>应用</Button></footer>}
      {p.status === 'applied' && <footer><span><Check size={12} />已应用</span><Button size="s" variant="ghost" icon={Undo2} onClick={() => void revertProposal(id)}>撤销此次修改</Button></footer>}
      {p.status === 'reverted' && <footer><span>已撤销</span></footer>}
      {p.status === 'discarded' && <footer><span>已放弃</span></footer>}
    </section>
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
