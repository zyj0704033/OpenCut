import { useEffect, useState, type ReactNode } from 'react';
import { services } from '@/app/services.ts';
import type { ProjectMeta } from '@/contracts';
import { Button, Dialog, Input, Select, TextArea, openDialog, toast } from '@/ui';
import { promptIdeas } from '../cases/index.ts';
import { createCase, updateCase } from '../store.ts';
import { CASE_GROUPS, type ArenaCase, type CaseGroup } from '../types.ts';
import { problemText } from './bits.tsx';
import css from './arena.module.css';

export const GROUPS = Object.keys(CASE_GROUPS) as CaseGroup[];
export interface CaseText { title: string; group: CaseGroup; prompt: string; focus: string }
export const EMPTY_CASE: CaseText = { title: '', group: 'creative', prompt: '', focus: '' };
/** 没起名字时用要求的开头 */
export const caseFields = (v: CaseText) => ({ title: v.title.trim() || v.prompt.trim().split(/[，。；\n]/)[0]!.slice(0, 16), group: v.group, prompt: v.prompt.trim(), focus: v.focus.split('\n').map((l) => l.trim()).filter(Boolean) });

/** 从建议里挑一条要求 */
function Ideas({ onPick }: { onPick(v: CaseText): void }) {
  const [group, setGroup] = useState<CaseGroup | null>(null), groups = GROUPS.filter((g) => promptIdeas.some((i) => i.group === g)), shown = promptIdeas.filter((i) => i.group === (group ?? groups[0]));
  if (!promptIdeas.length) return null;
  return (
    <div className={css.ideas} role="group" aria-label="建议的要求">
      <div className={css.chips}>{groups.map((g) => <button key={g} type="button" aria-pressed={g === (group ?? groups[0])} onClick={() => setGroup(g)}>{CASE_GROUPS[g]}</button>)}</div>
      {shown.map((i) => <button key={i.title} type="button" title={i.prompt} onClick={() => onPick({ title: i.title, group: i.group, prompt: i.prompt, focus: i.focus.join('\n') })}><b>{i.title}</b><span>{i.prompt}</span></button>)}
    </div>
  );
}
export function CaseFields({ value, onChange, compact }: { value: CaseText; onChange(v: CaseText): void; compact?: boolean }) {
  const set = (patch: Partial<CaseText>) => onChange({ ...value, ...patch });
  return (
    <>
      <label className={css.field}><span>要求<small>原样发给每位选手</small></span><TextArea rows={compact ? 3 : 4} value={value.prompt} placeholder="想让 Agent 做什么？例如：剪掉停顿，配上字幕" onChange={(e) => set({ prompt: e.target.value })} /></label>
      <details className={css.more} open={!compact || undefined}><summary>挑一条建议的要求</summary><Ideas onPick={onChange} /></details>
      <label className={css.field}><span>看点<small>评选时该注意什么，每行一条，可以不填</small></span><TextArea rows={2} value={value.focus} placeholder={'停顿是不是都剪干净了\n字幕有没有错字'} onChange={(e) => set({ focus: e.target.value })} /></label>
      <div className={css.pair}>
        <label className={css.field}><span>题目名称</span><Input value={value.title} maxLength={40} placeholder="不填则用要求的开头" onChange={(e) => set({ title: e.target.value })} /></label>
        <div className={css.field}><span>类别</span><Select label="类别" value={value.group} options={GROUPS.map((g) => ({ value: g, label: CASE_GROUPS[g] }))} onChange={(group) => set({ group })} /></div>
      </div>
    </>
  );
}

function CaseDialog({ edit, onClose, onSaved }: { edit?: ArenaCase; onClose(): void; onSaved(id: string): void }) {
  const [value, setValue] = useState<CaseText>(edit ? { ...edit, focus: edit.focus.join('\n') } : EMPTY_CASE), [drafts, setDrafts] = useState<ProjectMeta[] | null>(null), [draftId, setDraftId] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (!edit) void services().projects.list().then((l) => { const usable = l.filter((p) => p.durationMs > 0); setDrafts(usable); setDraftId(usable[0]?.id ?? null); }); }, [edit]);
  const save = async () => {
    setBusy(true);
    try {
      if (edit) { await updateCase({ ...edit, ...caseFields(value) }); onSaved(edit.id); } else onSaved((await createCase({ ...caseFields(value), draftId: draftId! })).id);
      onClose();
    } catch (error) { toast.error(problemText(error)); setBusy(false); }
  };
  let start: ReactNode = null;
  if (!edit) start = drafts?.length === 0 ? <p className={css.note}>还没有可用的草稿。先在首页新建一个并放进素材，再回来存成题目。</p>
    : <div className={css.field}><span>起始草稿<small>存下它现在的样子，之后再改草稿不影响题目</small></span><Select label="起始草稿" value={draftId} options={(drafts ?? []).map((p) => ({ value: p.id, label: p.name }))} onChange={setDraftId} /></div>;
  return (
    <Dialog title={edit ? '修改题目' : '把草稿存成题目'} width={560} onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" disabled={busy || !value.prompt.trim() || (!edit && !draftId)} onClick={() => void save()}>{edit ? '保存' : '存成题目'}</Button></>}>
      <div className={css.form}>{start}<CaseFields value={value} onChange={setValue} /></div>
    </Dialog>
  );
}
export const openCaseDialog = (onSaved: (id: string) => void, edit?: ArenaCase): void => { openDialog((close) => <CaseDialog {...(edit ? { edit } : {})} onClose={close} onSaved={onSaved} />); };
