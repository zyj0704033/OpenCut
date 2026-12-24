import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createProject } from '@/app/projects.ts';
import { Poster, demoPoster, openDemo, openTemplate, projectTemplates, templateDurationMs } from '@/content';
import { IconButton, Progress, toast } from '@/ui';
import { formatDuration } from '../lib/export-plan.ts';
import css from './home.module.css';

/** 首页的示例工程与成片模板 */
export function Starters() {
  const row = useRef<HTMLDivElement>(null), [ratio, setRatio] = useState<number | null>(null), [edge, setEdge] = useState({ start: true, end: false });
  const measure = () => { const el = row.current; if (el) setEdge({ start: el.scrollLeft < 4, end: el.scrollLeft + el.clientWidth > el.scrollWidth - 4 }); };
  useEffect(() => { measure(); window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure); }, []);
  const demo = async () => {
    if (ratio !== null) return;
    setRatio(0);
    try { await openDemo(setRatio); } catch (error) { console.warn(error); toast.error('示例工程下载失败，请检查网络后重试'); setRatio(null); }
  };
  const page = (direction: 1 | -1) => row.current?.scrollBy({ left: direction * row.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className={css.starters}>
      <button type="button" className={css.demo} onClick={() => void demo()} aria-label="打开示例工程：一日">
        <img src={demoPoster} alt="" />
        <span className={css.demoText}><em>示例工程</em><b>一日</b><small>43 秒短片，画面、配乐、旁白全部由代码生成。打开看看抠像、蒙版、曲线变速、卡点是怎么做的</small></span>
        <span className={css.demoPlay}><Play size={18} fill="currentColor" /></span>
        {ratio !== null && <span className={css.demoLoad}>正在准备示例素材<Progress value={ratio} /></span>}
      </button>
      <div className={css.templates}>
        <header><h2>从模板开始</h2><span className={css.spacer} /><IconButton icon={ChevronLeft} label="向左翻" size="s" disabled={edge.start} onClick={() => page(-1)} /><IconButton icon={ChevronRight} label="向右翻" size="s" disabled={edge.end} onClick={() => page(1)} /></header>
        <div ref={row} className={css.strip} onScroll={measure}>
          {projectTemplates.map((t) => (
            <button key={t.id} type="button" title={t.description} aria-label={`使用模板 ${t.name}`} onClick={() => void createProject({ name: t.name, ratio: t.ratio }).then(() => openTemplate(t))}>
              <span><Poster template={t} height={148} /><i>{formatDuration(templateDurationMs(t))}</i></span><b>{t.name}</b>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
