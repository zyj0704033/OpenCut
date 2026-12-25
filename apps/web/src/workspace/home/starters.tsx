import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createProject } from '@/app/projects.ts';
import { Poster, demoPoster, graphicDemoPoster, openDemo, openGraphicDemo, openTemplate, projectTemplates, templateDurationMs } from '@/content';
import { IconButton, Progress, toast } from '@/ui';
import { formatDuration } from '../lib/export-plan.ts';
import css from './home.module.css';

const DEMOS = [
  { name: '一日', tag: '示例短片', note: '抠像、蒙版、曲线变速、卡点', length: '0:43', poster: demoPoster, open: openDemo },
  { name: '极光为什么变多了', tag: '动效示例', note: '图表、标注、标题跟着口播出现', length: '0:20', poster: graphicDemoPoster, open: openGraphicDemo },
] as const;

/** 首页的示例工程与成片模板 */
export function Starters() {
  const row = useRef<HTMLDivElement>(null), [loading, setLoading] = useState<{ name: string; ratio: number } | null>(null), [edge, setEdge] = useState({ start: true, end: false });
  const measure = () => { const el = row.current; if (el) setEdge({ start: el.scrollLeft < 4, end: el.scrollLeft + el.clientWidth > el.scrollWidth - 4 }); };
  useEffect(() => { measure(); window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure); }, []);
  const demo = async ({ name, open }: (typeof DEMOS)[number]) => {
    if (loading) return;
    setLoading({ name, ratio: 0 });
    try { await open((ratio) => setLoading({ name, ratio })); } catch (error) { console.warn(error); toast.error('示例工程下载失败，请检查网络后重试'); setLoading(null); }
  };
  const page = (direction: 1 | -1) => row.current?.scrollBy({ left: direction * row.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className={css.starters}>
      <div className={css.demos}>
        {DEMOS.map((d) => (
          <button key={d.name} type="button" className={css.demo} onClick={() => void demo(d)} aria-label={`打开示例工程：${d.name}`}>
            <img src={d.poster} alt="" />
            <span className={css.demoText}><em>{d.tag} · {d.length}</em><b>{d.name}</b><small>{d.note}</small></span>
            <span className={css.demoPlay}><Play size={16} fill="currentColor" /></span>
            {loading?.name === d.name && <span className={css.demoLoad}>正在准备示例素材<Progress value={loading.ratio} /></span>}
          </button>
        ))}
      </div>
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
