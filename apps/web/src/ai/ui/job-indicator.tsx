import { X } from 'lucide-react';
import { IconButton, PopoverButton, Progress, Spinner } from '@/ui';
import { jobStore } from '../jobs.ts';
import css from './ai.module.css';

/** 顶栏上的任务进度：没有任务时不占位置 */
export function JobIndicator() {
  const jobs = jobStore((s) => s.jobs);
  if (!jobs.length) return null;
  const known = jobs.filter((j) => j.ratio !== null), ratio = known.length ? known.reduce((n, j) => n + j.ratio!, 0) / known.length : null;
  return (
    <PopoverButton placement="bottom-end" label="智能任务" button={({ ref, open, toggle }) => (
      <button ref={ref} type="button" className={css.jobChip} aria-label={`智能任务：${jobs[0]!.title}`} aria-expanded={open} onClick={toggle}>
        <Spinner /><span>{jobs.length > 1 ? `${jobs.length} 个任务` : jobs[0]!.title}</span>{ratio !== null && <b>{Math.round(ratio * 100)}%</b>}
      </button>
    )}>{() => <div className={css.jobs}>{jobs.map((j) => <JobRow key={j.id} id={j.id} />)}</div>}</PopoverButton>
  );
}
export function JobRow({ id }: { id: number }) {
  const job = jobStore((s) => s.jobs.find((j) => j.id === id));
  if (!job) return null;
  return (
    <div className={css.job}>
      <div><strong>{job.title}</strong><span>{job.detail}</span></div>
      {job.ratio === null ? <Spinner /> : <b>{Math.round(job.ratio * 100)}%</b>}
      <IconButton icon={X} label="取消任务" size="s" onClick={job.cancel} />
      <Progress value={job.ratio ?? 0} />
    </div>
  );
}
/** 面板内的进度：显示指定标题的任务 */
export function InlineJob({ titles }: { titles: readonly string[] }) {
  const id = jobStore((s) => s.jobs.find((j) => titles.includes(j.title))?.id);
  return id === undefined ? null : <div className={css.inlineJob}><JobRow id={id} /></div>;
}
export const useJobRunning = (titles: readonly string[]): boolean => jobStore((s) => s.jobs.some((j) => titles.includes(j.title)));
