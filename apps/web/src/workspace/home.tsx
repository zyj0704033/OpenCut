import { formatSeconds } from '@opencut/core';
import { Film, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ProjectMeta } from '@/contracts';
import { createProject, openProject } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { Button, confirmDialog, openContextMenu, promptDialog } from '@/ui';
import css from './workspace.module.css';

function Cover({ blob }: { blob: Blob | null }) {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return <div className={css.cover}>{url ? <img src={url} alt="" /> : <Film size={28} />}</div>;
}
export function Home() {
  const [list, setList] = useState<ProjectMeta[]>([]);
  const reload = () => void services().projects.list().then(setList);
  useEffect(reload, []);
  return (
    <main className={css.home}>
      <div className={css.hero}><h1>OpenCut</h1><Button size="l" variant="primary" icon={Plus} onClick={() => void createProject()}>开始创作</Button></div>
      <div className={css.grid}>
        {list.map((p) => (
          <button key={p.id} type="button" className={css.card} onClick={() => void openProject(p.id)} onContextMenu={(e) => openContextMenu(e, [
            { label: '重命名', onSelect: () => void promptDialog('重命名草稿', p.name).then(async (n) => { if (n) { await services().projects.rename(p.id, n); reload(); } }) },
            { label: '创建副本', onSelect: () => void services().projects.duplicate(p.id).then(reload) },
            { label: '删除', danger: true, onSelect: () => void confirmDialog({ title: '删除草稿', message: `确定删除「${p.name}」？此操作不可恢复。`, danger: true, confirm: '删除' }).then(async (ok) => { if (ok) { await services().projects.remove(p.id); await services().projects.collectGarbage(); reload(); } }) },
          ])}>
            <Cover blob={p.cover} /><div>{p.name}</div><small>{formatSeconds(p.durationMs)} · {new Date(p.updatedAtMs).toLocaleString('zh-CN')}</small>
          </button>
        ))}
      </div>
    </main>
  );
}
