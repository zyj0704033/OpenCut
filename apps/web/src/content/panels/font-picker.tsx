import { catalog, type FontResource } from '@opencut/core';
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { importFiles, pickFiles } from '@/app/import.ts';
import { editor, markRecent, useEditor, useUi } from '@/store';
import { Button, Empty, PopoverButton, SearchInput, toast } from '@/ui';
import { isFontReadable } from '../text/fonts.ts';
import css from './content.module.css';
import { drawFontName, enqueue } from './thumb.ts';

interface Entry { id: string; name: string; hint: string; sample: string }
const entry = (r: FontResource): Entry => ({ id: r.id, name: r.name, hint: r.tags[0] ?? '', sample: r.name });

function Item({ font, active, onPick }: { font: Entry; active: boolean; onPick(): void }) {
  const ref = useRef<HTMLCanvasElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (active) button.current?.scrollIntoView({ block: 'center' }); }, [active]);
  useEffect(() => {
    const canvas = ref.current!, observer = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { observer.disconnect(); enqueue(() => drawFontName(canvas, font.id, font.sample, editor.draft)); } });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [font.id, font.sample]);
  return <button ref={button} type="button" role="option" aria-selected={active} aria-label={font.name} data-font={font.id} title={font.name} className={css.fontItem} onClick={onPick}><canvas ref={ref} width={356} height={68} /><small>{font.hint}</small></button>;
}
function List({ value, onPick }: { value: string; onPick(id: string): void }) {
  const [text, setText] = useState(''), recents = useUi((s) => s.recents), assets = useEditor((s) => s.draft.assets);
  const own = Object.values(assets).filter((a) => a.type === 'font').map((a): Entry => ({ id: a.id, name: a.name.replace(/\.\w+$/, ''), hint: '已导入', sample: a.name.replace(/\.\w+$/, '') })), all = catalog.list('font');
  const recent = recents.map((id) => all.find((r) => r.id === id)).filter((r) => r !== undefined).slice(0, 5), q = text.trim().toLowerCase();
  const groups: [string, Entry[]][] = q ? [['', [...own.filter((f) => f.name.toLowerCase().includes(q)), ...(catalog.search({ kind: 'font', text: q }) as FontResource[]).map(entry)]]]
    : [['我的字体', own], ['最近使用', recent.map(entry)], ...catalog.categories('font').map((c): [string, Entry[]] => [c, all.filter((r) => r.category === c).map(entry)])];
  const add = async () => { const files = await pickFiles({ accept: '.ttf,.otf,.woff,.woff2', multiple: true }); if (!files.length) return; const ok = await Promise.all(files.map(isFontReadable)), bad = files.filter((_, i) => !ok[i]); if (bad.length) toast.error(`${bad.map((f) => `「${f.name}」`).join('')}不是可用的字体文件`); const good = files.filter((_, i) => ok[i]); if (!good.length) return; const ids = await importFiles(good, { folder: '字体' }); if (ids[0]) onPick(ids[0]); };
  let marked = false;
  return (
    <div className={css.fontPicker}>
      <div className={css.fontSearch}><SearchInput value={text} onChange={setText} placeholder="搜索字体名称或风格" /></div>
      <div className={css.fontList} role="listbox" aria-label="字体">
        {groups.every(([, l]) => !l.length) && <Empty>没有找到相关字体</Empty>}
        {groups.map(([title, list]) => list.length > 0 && <div key={title || 'only'}>{title && <h3>{title}</h3>}{list.map((f) => { const active = f.id === value && !marked; marked ||= active; return <Item key={f.id} font={f} active={active} onPick={() => onPick(f.id)} />; })}</div>)}
      </div>
      <div className={css.fontSearch}><Button block size="s" icon={Plus} onClick={() => void add()}>导入字体文件</Button></div>
    </div>
  );
}
/** 字体选择：每个字体用自身显示，点选后浮层保持打开便于连续试 */
export function FontPicker({ value, onPick }: { value: string; onPick(id: string): void }) {
  const name = useEditor((s) => catalog.getOf('font', value)?.name ?? s.draft.assets[value]?.name.replace(/\.\w+$/, '') ?? '未知字体');
  return (
    <PopoverButton label="选择字体" placement="bottom-end" button={({ ref, open, toggle }) => <button ref={ref} type="button" className={css.fontButton} aria-label="字体" aria-haspopup="listbox" aria-expanded={open} onClick={toggle}><span>{name}</span><ChevronDown size={13} /></button>}>
      {() => <List value={value} onPick={(id) => { onPick(id); if (catalog.get(id)) markRecent(id); }} />}
    </PopoverButton>
  );
}
