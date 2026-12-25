import { useState } from 'react';
import { Button, Dialog, Input, Segmented, Select, openDialog, toast } from '@/ui';
import type { AgentKind, EditChoice } from '../../../../../packages/cli/src/arena/protocol.ts';
import { AGENT_NAMES, EDIT_NAMES, arenaStore, contenderLabel, newId, saveContender } from '../store.ts';
import type { Contender } from '../types.ts';
import { problemText } from './bits.tsx';
import { FIELDS, differences, sameContender, versionOptions } from './lib.ts';
import css from './arena.module.css';

export const newContender = (patch: Partial<Contender> = {}): Contender => ({ name: '', agent: 'claude', model: '', version: 'current', edit: 'default', ...patch, id: newId('contender') });
const MODELS: Record<AgentKind, string[]> = { claude: ['opus', 'sonnet', 'haiku'], codex: [], other: [] };

export const OLD_VERSION_NOTE = '选旧版本，换掉的是给 Agent 的说明、工具和剪辑库；网页里的智能工具和画面渲染仍是当前版本。';

function ContenderDialog({ initial, base, onClose, onSaved }: { initial: Contender; /** 从它复制而来 */ base?: Contender; onClose(): void; onSaved?(id: string): void }) {
  const [c, setC] = useState(initial), [busy, setBusy] = useState(false), versions = arenaStore((s) => s.versions), agents = arenaStore((s) => s.agents);
  const set = (patch: Partial<Contender>) => setC({ ...c, ...patch });
  const version = versions.find((v) => v.id === c.version), choices = version?.editChoices ?? ['default'], missing = agents.find((a) => a.kind === c.agent)?.installed === false;
  const changed = base ? differences([base, c]) : [];
  const save = async () => {
    const next = { ...c, name: c.name.trim(), model: c.model.trim() }, { contenders } = arenaStore.getState(), same = contenders.some((x) => x.id === c.id) ? undefined : sameContender(next, contenders);
    setBusy(true);
    try { if (!same) await saveContender(next); onSaved?.((same ?? next).id); onClose(); if (same) toast.info(`已有设置相同的「${contenderLabel(same)}」，直接选中它`); } catch (error) { toast.error(problemText(error)); setBusy(false); }
  };
  return (
    <Dialog title={base ? '复制选手，改其中一项' : '选手'} width={500} onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" disabled={busy || (base && !changed.length)} onClick={() => void save()}>保存</Button></>}>
      <div className={css.form}>
        {base && <p className={css.note} data-kind={changed.length > 1 ? 'warn' : undefined}>{!changed.length ? `下面和「${contenderLabel(base)}」完全相同。只改一项，结果的差别就来自这一项。` : changed.length === 1 ? `只有「${FIELDS[changed[0]!]}」不同，可以看出它带来的变化。` : `改了 ${changed.length} 项（${changed.map((f) => FIELDS[f]).join('、')}），结果有差别时分不清是哪一项带来的。`}</p>}
        <div className={css.field}><span>Agent</span><Segmented label="Agent" value={c.agent} options={(Object.keys(AGENT_NAMES) as AgentKind[]).map((value) => ({ value, label: AGENT_NAMES[value] }))} onChange={(agent) => set({ agent, model: '' })} />
          {c.agent === 'other' ? <small>只能手动运行：页面给出接入配置和提示词，你在自己的 Agent 里跑。</small> : missing && <small data-kind="warn">这台电脑上没有找到 {c.agent} 命令。装好并登录后，回到新对比页点「重新检查」。</small>}</div>
        <div className={css.field}><span>模型<small>留空用它自己的默认模型</small></span><Input value={c.model} aria-label="模型" maxLength={80} placeholder={c.agent === 'claude' ? '默认' : c.agent === 'codex' ? '默认，或填 codex -m 后面的名字' : '记个名字，方便以后分辨'} onChange={(e) => set({ model: e.target.value })} />
          {MODELS[c.agent].length > 0 && <div className={css.chips}><button type="button" aria-pressed={!c.model} onClick={() => set({ model: '' })}>默认</button>{MODELS[c.agent].map((m) => <button key={m} type="button" aria-pressed={c.model === m} onClick={() => set({ model: m })}>{m}</button>)}</div>}</div>
        <div className={css.field}><span>OpenCut 版本</span><Select label="OpenCut 版本" value={c.version} placeholder={c.version.slice(0, 7)} options={versionOptions(versions)} onChange={(id) => { const allowed = versions.find((v) => v.id === id)?.editChoices ?? []; set({ version: id, edit: allowed.includes(c.edit) ? c.edit : 'default' }); }} />
          <small>{c.version === 'current' ? '就是文件夹里现在的代码。改完 Agent 直接来测，不用先提交。' : OLD_VERSION_NOTE}</small></div>
        <div className={css.field}><span>编辑方式<small>Agent 用什么办法改时间线</small></span><Select label="编辑方式" value={c.edit} options={choices.map((value: EditChoice) => ({ value, label: EDIT_NAMES[value] }))} disabled={choices.length < 2} onChange={(edit) => set({ edit })} />{choices.length < 2 && <small>这个版本只有一种方式。</small>}</div>
        <label className={css.field}><span>名称</span><Input value={c.name} maxLength={40} placeholder={c.agent === 'other' ? '是哪个 Agent，如 Cursor' : contenderLabel({ ...c, name: '' })} onChange={(e) => set({ name: e.target.value })} /></label>
      </div>
    </Dialog>
  );
}
export const openContenderDialog = (initial: Contender, options: { base?: Contender; onSaved?(id: string): void } = {}): void => { openDialog((close) => <ContenderDialog initial={initial} {...options} onClose={close} />); };
