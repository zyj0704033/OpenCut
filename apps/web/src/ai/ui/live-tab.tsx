import { Check, CircleAlert, Copy, PlugZap, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { cancelPreview, editor, editorStore, uiStore, useEditor } from '@/store';
import { Button, Spinner, Switch, toast } from '@/ui';
import { agentName, liveStore, setLiveEnabled, type Activity } from '../live/store.ts';
import { GRAPHIC_IDEAS, openMakeGraphic } from '@/graphics/ask.tsx';
import css from './ai.module.css';
import { openPanel, PANEL_ID, panelStore } from './panel-store.ts';

/** 顶栏提示：本地智能体来过之后出现，正在操作时说明在做什么 */
export function LiveChip() {
  const agent = liveStore((s) => (s.info && s.enabled ? s.agent : null)), running = liveStore((s) => s.items.findLast((i) => i.state === 'running')?.title);
  if (!agent) return null;
  const toggle = () => { if (uiStore.getState().sidePanel === PANEL_ID && panelStore.getState().tab === 'live') uiStore.getState().set({ sidePanel: null }); else openPanel('live'); };
  return <button type="button" className={css.jobChip} aria-label={`本地 Agent：${agentName(agent)}`} onClick={toggle}>{running ? <Spinner /> : <PlugZap size={13} />}<span>{agentName(agent)}{running ? ` · ${running}` : ''}</span></button>;
}

function CopyBox({ label, text }: { label: string; text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => toast.error('没能复制，请手动选中文字')); };
  return <div className={css.copyBox}><code>{text}</code><Button size="s" icon={done ? Check : Copy} aria-label={`复制${label}`} onClick={copy}>{done ? '已复制' : '复制'}</Button></div>;
}
export function LiveTab() {
  const info = liveStore((s) => s.info), enabled = liveStore((s) => s.enabled), items = liveStore((s) => s.items), id = useEditor((s) => s.draft.id), name = useEditor((s) => s.draft.name), root = info?.root.replace(/[\\/]$/, '') ?? '', slash = info?.windows ? '\\' : '/';
  const command = `node "${[root, 'packages', 'cli', 'src', 'main.ts'].join(slash)}" mcp`;
  if (!info) return <div className={css.chat}><div className={css.welcome}><span className={css.orb}><PlugZap size={22} /></span><h2>没有连上本机服务</h2><p>本地 Agent 要经过 OpenCut 的本机服务来操作网页。请确认运行 npm start 的终端还开着，恢复后会自动连上。</p></div></div>;
  return (
    <div className={css.chat}>
      <label className={css.liveSwitch}><span><strong>允许本地 Agent 编辑</strong><small>{enabled ? '已就绪，改动会直接出现在时间线上，随时可以撤销' : '已暂停，本地 Agent 不能读取或修改草稿'}</small></span><Switch label="允许本地 Agent 编辑" checked={enabled} onChange={setLiveEnabled} /></label>
      {items.length > 0 && <Log items={items} />}
      <section className={css.guide}>
        <h3>让 Claude Code 或 Codex 直接剪这个视频</h3>
        <p>保持这份草稿打开，把这句话发给它，后面写上你想要的效果。它只会改这一份，你可以另开窗口看别的草稿：</p>
        <CopyBox label="提示词" text={`用 OpenCut 剪辑草稿「${name}」（编号 ${id}），只改这一份。操作方法见 ${root}${slash}AGENTS.md。我想要：`} />
        <h3>让它为这条视频现做动效</h3>
        <p>图表、标注、标题、关键词，它会对着画面和每个字的时刻写代码画出来。先把播放头移到那句话上，再点一个试试：</p>
        <div className={css.ideas}>{GRAPHIC_IDEAS.map((i) => <button key={i} type="button" onClick={() => openMakeGraphic(i)}>{i}</button>)}</div>
        <h3>长期使用：装成 MCP 工具</h3>
        <p>在终端里运行一次，以后新开的对话直接说「用 OpenCut 剪……」就行。Codex 建议用这种方式。</p>
        <h4>Claude Code</h4><CopyBox label="Claude Code 接入命令" text={`claude mcp add --scope user opencut -- ${command}`} />
        <h4>Codex</h4><CopyBox label="Codex 接入命令" text={`codex mcp add opencut -- ${command}`} />
      </section>
    </div>
  );
}

/** 撤的就是这一步，不受动效里还没生效的改动影响 */
const undoOwn = () => { if (editorStore.getState().previewing) cancelPreview(); else editor.undo(); };
function Log({ items }: { items: Activity[] }) {
  const { entries, position } = useEditor((s) => s.history), last = entries[position - 1]?.id, shown = items.slice(-12).reverse();
  return (
    <section className={css.live} aria-label="本地 Agent 的操作">
      {shown.map((i) => {
        const at = i.historyId === null ? -1 : entries.findIndex((e) => e.id === i.historyId), undone = i.historyId !== null && at >= position;
        return (
          <div key={i.id} className={css.step} data-state={i.state}>
            {i.state === 'running' ? <Spinner /> : i.state === 'ok' ? <Check size={12} /> : <CircleAlert size={12} />}
            <span>{i.title}</span><em>{undone ? '已撤销' : i.note}</em>
            {i.historyId !== null && i.historyId === last && <button type="button" onClick={undoOwn}><Undo2 size={11} />撤销</button>}
          </div>
        );
      })}
    </section>
  );
}
