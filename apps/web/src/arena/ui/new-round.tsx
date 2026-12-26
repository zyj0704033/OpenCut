import { CircleCheck, Copy, Ellipsis, FolderPlus, Pencil, Play, Plug, Plus, Trash2, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton, MenuButton, Segmented, confirmDialog, toast, type MenuItem } from '@/ui';
import { startRound } from '../runner.ts';
import { rivalOf } from '../stats.ts';
import { AGENT_NAMES, EDIT_NAMES, arenaStore, contenderLabel, loadArena, removeCase, removeContender, saveContender, snapshotOf } from '../store.ts';
import { CASE_GROUPS, type ArenaCase, type Contender } from '../types.ts';
import { problemText } from './bits.tsx';
import { GROUPS, openCaseDialog } from './case-form.tsx';
import { OLD_VERSION_NOTE, newContender, openContenderDialog } from './contender-dialog.tsx';
import { FIELDS, differences, previousVersion, sameContender, versionName } from './lib.ts';
import { go } from './route.ts';
import { selectCase, setupStore, toggled } from './setup.ts';
import css from './arena.module.css';

const ATTEMPTS = ['1', '2', '3', '5'] as const;
const more = (label: string, items: () => MenuItem[]) => <MenuButton placement="bottom-end" items={items}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton size="s" icon={Ellipsis} label={label} onClick={toggle} /></span>}</MenuButton>;

export function NewRound({ initialCase }: { initialCase: string | null }) {
  const cases = arenaStore((s) => s.cases), contenders = arenaStore((s) => s.contenders), setup = setupStore();
  useEffect(() => { if (initialCase && cases.some((c) => c.id === initialCase)) selectCase(initialCase); }, [initialCase, cases]);
  // 第一次来，先替用户选上现成的两位
  useEffect(() => { if (contenders.length > 1 && !setupStore.getState().contenderIds.some((id) => contenders.some((c) => c.id === id))) setupStore.setState({ contenderIds: contenders.slice(0, 2).map((c) => c.id) }); }, [contenders.length > 1]);
  // 选过之后又被删掉的不算
  const chosenCases = cases.filter((c) => setup.caseIds.includes(c.id)), chosen = contenders.filter((c) => setup.contenderIds.includes(c.id));
  return (
    <div className={css.new}>
      <CaseList cases={cases} chosen={setup.caseIds} />
      <ContenderList contenders={contenders} chosen={chosen} />
      <Start cases={chosenCases} contenders={chosen} />
    </div>
  );
}

function CaseList({ cases, chosen }: { cases: ArenaCase[]; chosen: string[] }) {
  const toggle = (id: string) => setupStore.setState((s) => ({ caseIds: toggled(s.caseIds, id) }));
  const remove = async (c: ArenaCase) => { if (await confirmDialog({ title: '删除题目', message: `删除「${c.title}」？以前的成绩会保留。`, danger: true, confirm: '删除' })) await removeCase(c.id); };
  const count = cases.filter((c) => chosen.includes(c.id)).length;
  return (
    <section className={css.step} aria-labelledby="arena-cases">
      <header><i>1</i><h2 id="arena-cases">选题目</h2><small>{count ? `已选 ${count} 道` : '可以选多道'}</small><span className={css.gap} /><Button size="s" icon={FolderPlus} onClick={() => openCaseDialog((id) => selectCase(id))}>把草稿存成题目</Button></header>
      <div className={css.scroll}>
        {GROUPS.map((g) => {
          // 自建的排在前面
          const list = cases.filter((c) => c.group === g).sort((a, b) => Number(a.builtin) - Number(b.builtin) || (a.builtin ? 0 : b.createdAtMs - a.createdAtMs)), all = list.length > 0 && list.every((c) => chosen.includes(c.id));
          return list.length > 0 && (
            <section key={g} aria-label={CASE_GROUPS[g]}>
              <h3>{CASE_GROUPS[g]}<button type="button" aria-label={`${all ? '取消选择' : '全选'}${CASE_GROUPS[g]}`} onClick={() => setupStore.setState((s) => ({ caseIds: all ? s.caseIds.filter((id) => !list.some((c) => c.id === id)) : [...new Set([...s.caseIds, ...list.map((c) => c.id)])] }))}>{all ? '取消' : '全选'}</button></h3>
              {list.map((c) => (
                <div key={c.id} className={css.case} data-on={chosen.includes(c.id) || undefined}>
                  <button type="button" role="checkbox" aria-checked={chosen.includes(c.id)} aria-label={c.title} onClick={() => toggle(c.id)}>
                    <b>{c.title}{!c.builtin && <em>我的</em>}<em data-kind={c.checkable ? 'auto' : undefined}>{c.checkable ? '自动核对' : '由你评判'}</em></b>
                    <p>{c.prompt}</p>
                    {c.focus.length > 0 && <small>看点：{c.focus.join('；')}</small>}
                  </button>
                  {!c.builtin && more(`${c.title} 的更多操作`, () => [{ label: '修改', icon: Pencil, onSelect: () => openCaseDialog(() => undefined, c) }, { label: '删除', icon: Trash2, danger: true, onSelect: () => void remove(c) }])}
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </section>
  );
}

function ContenderList({ contenders, chosen }: { contenders: Contender[]; chosen: Contender[] }) {
  const versions = arenaStore((s) => s.versions), agents = arenaStore((s) => s.agents);
  const select = (id: string) => setupStore.setState((s) => ({ contenderIds: s.contenderIds.includes(id) ? s.contenderIds : [...s.contenderIds, id] }));
  const copy = (c: Contender) => openContenderDialog(newContender({ agent: c.agent, model: c.model, version: c.version, edit: c.edit }), { base: c, onSaved: select });
  const remove = async (c: Contender) => { if (await confirmDialog({ title: '删除选手', message: `删除「${contenderLabel(c)}」？以前的成绩会保留。`, danger: true, confirm: '删除' })) await removeContender(c.id); };
  const pair = async (a: Partial<Contender>, b: Partial<Contender>) => {
    // 已有同样设置的就直接选中，免得列表里堆满一样的
    const list = [a, b].map((x) => { const c = newContender(x); return sameContender(c, contenders) ?? c; });
    try { for (const c of list) if (!contenders.includes(c)) await saveContender(c); setupStore.setState({ contenderIds: list.map((c) => c.id) }); } catch (error) { toast.error(problemText(error)); }
  };
  const older = previousVersion(versions), diff = differences(chosen);
  const kinds = versions[0]?.editChoices ?? [];
  return (
    <section className={css.step} aria-labelledby="arena-contenders">
      <header><i>2</i><h2 id="arena-contenders">选选手</h2><small>{chosen.length ? `已选 ${chosen.length} 位` : '一位或多位'}</small><span className={css.gap} /><Button size="s" icon={Plus} onClick={() => openContenderDialog(newContender(), { onSaved: select })}>新增</Button></header>
      <div className={css.scroll}>
        {contenders.map((c) => {
          const on = chosen.includes(c), missing = c.agent !== 'other' && agents.find((a) => a.kind === c.agent)?.installed === false, gone = versions.length > 0 && !versions.some((v) => v.id === c.version);
          return (
            <div key={c.id} className={css.contender} data-on={on || undefined}>
              <button type="button" role="checkbox" aria-checked={on} aria-label={contenderLabel(c)} onClick={() => setupStore.setState((s) => ({ contenderIds: toggled(s.contenderIds, c.id) }))}>
                <b>{contenderLabel(c)}</b>
                <dl>
                  {([['agent', AGENT_NAMES[c.agent]], ['model', c.model || '默认模型'], ['version', versionName(c.version, versions)], ['edit', EDIT_NAMES[c.edit]]] as const).map(([k, v]) => <div key={k} data-differs={(on && diff.includes(k)) || undefined}><dt>{FIELDS[k]}</dt><dd title={v}>{v}</dd></div>)}
                </dl>
                {missing && <small data-kind="warn"><TriangleAlert size={12} />没有找到 {c.agent} 命令</small>}
                {gone && <small data-kind="warn"><TriangleAlert size={12} />找不到这个版本，请换一个</small>}
                {c.agent === 'other' && <small>只能手动运行</small>}
              </button>
              <div><IconButton size="s" icon={Copy} label="复制后只改一项" onClick={() => copy(c)} />{more(`${contenderLabel(c)} 的更多操作`, () => [{ label: '修改和改名', icon: Pencil, onSelect: () => openContenderDialog(c) }, { label: '复制后只改一项', icon: Copy, onSelect: () => copy(c) }, { label: '删除', icon: Trash2, danger: true, onSelect: () => void remove(c) }])}</div>
            </div>
          );
        })}
        <details className={css.presets} open={contenders.length < 2 || undefined}>
          <summary>常见的比法</summary>
          <div>
            <p><Users size={15} />选手 = Agent + 模型 + OpenCut 版本 + 编辑方式。想比什么？</p>
            {older && <button type="button" onClick={() => void pair({ version: 'current' }, { version: older.id })}><b>新版本 对 旧版本</b><span>当前版本 和 {versionName(older.id, versions)}</span></button>}
            <button type="button" onClick={() => void pair({ model: 'opus' }, { model: 'sonnet' })}><b>换个模型</b><span>同样用 Claude Code，opus 和 sonnet</span></button>
            <button type="button" onClick={() => void pair({ agent: 'claude' }, { agent: 'codex' })}><b>换个 Agent</b><span>Claude Code 和 Codex</span></button>
            {kinds.includes('code') && kinds.includes('tools') && <button type="button" onClick={() => void pair({ edit: 'code' }, { edit: 'tools' })}><b>换种编辑方式</b><span>写代码剪辑 和 逐个调用工具</span></button>}
          </div>
        </details>
      </div>
    </section>
  );
}

function Start({ cases, contenders }: { cases: ArenaCase[]; contenders: Contender[] }) {
  const { attempts, mode } = setupStore(), service = arenaStore((s) => s.service), agents = arenaStore((s) => s.agents), versions = arenaStore((s) => s.versions), trials = arenaStore((s) => s.trials), [busy, setBusy] = useState(false);
  const runs = cases.length * contenders.length * attempts, diff = differences(contenders), manual = mode === 'manual';
  const missing = [...new Set(contenders.filter((c) => agents.find((a) => a.kind === c.agent)?.installed === false).map((c) => c.agent))], others = contenders.some((c) => c.agent === 'other'), old = contenders.some((c) => c.version !== 'current');
  const gone = versions.length > 0 && contenders.some((c) => !versions.some((v) => v.id === c.version));
  /** 每位都能找到一位只差一项的对手 */
  const paired = contenders.every((a) => contenders.some((b) => differences([a, b]).length === 1));
  const accounts = [...new Set(contenders.map((c) => (c.agent === 'claude' ? 'Claude' : c.agent === 'codex' ? 'Codex' : '其他 Agent')))].join('、');
  /** 只选一位时，用以前的成绩来对照 */
  const [only] = contenders, alone = contenders.length === 1, rivals = alone ? cases.map((c) => rivalOf(snapshotOf(only!), c.id, trials, versions)) : [], bare = cases.filter((_, i) => !rivals[i]);
  const todo = !cases.length ? '先选至少一道题目' : !contenders.length ? '再选至少一位选手' : alone && bare.length ? `${bare.length === cases.length ? '' : `「${bare[0]!.title}」`}还没有以前的成绩可以对照，请再选一位选手` : service === 'missing' ? '先连上本机服务' : gone ? '有选手的版本找不到了，请先换一个' : !manual && missing.length ? `先安装 ${missing.join('、')}，或改成手动运行` : null;
  const start = async () => {
    setBusy(true);
    try { const round = await startRound({ caseIds: cases.map((c) => c.id), contenderIds: contenders.map((c) => c.id), attempts, mode }); go('round', round.id); } catch (error) { toast.error(problemText(error)); setBusy(false); }
  };
  return (
    <section className={css.step} aria-labelledby="arena-start">
      <header><i>3</i><h2 id="arena-start">开始</h2></header>
      <div className={css.scroll}>
        <div className={css.form}>
          {service === 'missing' && <div className={css.alert} role="alert"><Plug size={15} /><div><b>没有连上本机服务</b>Agent 要经过它来操作网页。请在 OpenCut 文件夹里运行 <code>npm start</code>，用它给出的地址打开。以前的成绩仍然可以看。<Button size="s" onClick={() => void loadArena()}>重新检查</Button></div></div>}
          <div className={css.field}><span>怎么运行</span><Segmented label="怎么运行" value={mode} options={[{ value: 'auto', label: '自动' }, { value: 'manual', label: '手动' }]} onChange={(m) => setupStore.setState({ mode: m })} />
            <small>{manual ? '页面给出命令，你粘贴到终端或别的 Agent 里跑，跑完点「剪完了」。' : '在后台替你启动 Agent，自己剪完。期间请让这个页面开着。'}</small></div>
          <div className={css.field}><span>每题跑几次</span><Segmented label="每题跑几次" value={String(attempts) as (typeof ATTEMPTS)[number]} options={ATTEMPTS.map((value) => ({ value, label: value }))} onChange={(v) => setupStore.setState({ attempts: Number(v) })} />
            <small>{attempts === 1 ? 'Agent 每次发挥不同，只跑一次可能是碰巧。' : '次数越多，结果越可信。'}</small></div>
          <div className={css.total}>
            <strong>{runs || '—'}<small>次运行</small></strong>
            <p>{cases.length} 道题 × {contenders.length} 位选手 × {attempts} 次</p>
          </div>
          {runs > 0 && <p className={css.note}>用的是你自己的 {accounts} 账号额度，每次运行都会消耗。</p>}
          {alone && cases.length > 0 && !bare.length && <p className={css.note}><CircleCheck size={13} />剪完后自动和以前的成绩并排：{[...new Set(rivals.map((t) => contenderLabel(t!.contender)))].join('、')}。</p>}
          {contenders.length > 1 && <p className={css.note} data-kind={diff.length > 1 && !paired ? 'warn' : undefined}>{!diff.length ? '这几位选手的设置完全相同，比的是发挥是否稳定。' : diff.length === 1 ? <><CircleCheck size={13} />只有「{FIELDS[diff[0]!]}」不同，差别就来自它。</> : paired ? '两两比较时，看只差一项的那一组，最能说明问题。' : `选手的${diff.map((d) => FIELDS[d]).join('、')}都不同，分不清差别来自哪一项。`}</p>}
          {!manual && others && <p className={css.note}>「其他 Agent」不能自动启动，轮到它时按页面上的说明手动运行。</p>}
          {old && <p className={css.note}>{OLD_VERSION_NOTE}</p>}
          {!manual && missing.length > 0 && <p className={css.note} data-kind="warn">没有找到 {missing.join('、')} 命令。在终端里装好并登录，再点<button type="button" onClick={() => void loadArena()}>重新检查</button></p>}
        </div>
      </div>
      <footer><Button variant="primary" size="l" block icon={Play} disabled={busy || todo !== null || !runs} onClick={() => void start()}>{busy ? '正在准备…' : '开始对比'}</Button>{todo && <small>{todo}</small>}</footer>
    </section>
  );
}
