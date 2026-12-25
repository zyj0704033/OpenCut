import { ArrowLeft, Swords } from 'lucide-react';
import { useEffect } from 'react';
import { closeProject } from '@/app/projects.ts';
import { IconButton, Spinner } from '@/ui';
import { useActiveTrials } from '../runner.ts';
import { arenaStore, loadArena } from '../store.ts';
import { Board } from './board.tsx';
import { PickedView, RoundView } from './compare.tsx';
import { NewRound } from './new-round.tsx';
import { go, useRoute } from './route.ts';
import css from './arena.module.css';

export function ArenaPage() {
  const route = useRoute(), ready = arenaStore((s) => s.ready), running = useActiveTrials().length;
  useEffect(() => { void loadArena(); }, []);
  const tabs = [['new', '新对比', []], ['round', '对比', ['round']], ['board', '成绩单', ['board']]] as const, current = route.page === 'view' ? 'board' : route.page;
  return (
    <main className={css.page}>
      <header className={css.top}>
        <IconButton icon={ArrowLeft} label="回到首页" onClick={() => void closeProject()} />
        <Swords size={17} /><h1>Agent 评测</h1>
        <nav aria-label="评测">{tabs.map(([id, title, path]) => <button key={id} type="button" aria-current={current === id ? 'page' : undefined} onClick={() => go(...path)}>{title}{id === 'round' && running > 0 && <em aria-label={`${running} 个正在运行`}>{running}</em>}</button>)}</nav>
        <small>同一份草稿、同一句要求，看谁剪得更好</small>
      </header>
      {!ready ? <div className={css.nothing}><Spinner /></div> : route.page === 'new' ? <NewRound initialCase={route.case} /> : route.page === 'board' ? <Board /> : route.page === 'round' ? <RoundView roundId={route.round} caseId={route.case} attempt={route.attempt} /> : <PickedView ids={route.trials} />}
    </main>
  );
}
