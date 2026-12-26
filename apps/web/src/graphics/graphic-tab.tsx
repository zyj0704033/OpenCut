import { graphicOf, graphicTimings, realignGraphic, refitGraphic, type Clip, type Draft, type Graphic } from '@opencut/core';
import { Check, CircleAlert, Copy, ExternalLink, Play, RefreshCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { seekTimeline } from '@/app/seek.ts';
import { services } from '@/app/services.ts';
import { useEditor } from '@/store';
import { Button, NumberField, Progress, Section, toast } from '@/ui';
import { Row } from '@/workspace/inspector/rows.tsx';
import shared from '@/workspace/inspector/inspector.module.css';
import { WishBox, editPrompt } from './ask.tsx';
import { changeGraphic, discardEdit, editOf, edited, graphicStore, refreshStatus, retryEdit, type GraphicEdit } from './edits.ts';
import css from './graphics.module.css';
import { GraphicParams } from './params.tsx';
import { realign } from './place.ts';
import { askTrust, viewSource } from './source-dialog.tsx';

const LICENSE = 'https://www.remotion.dev/docs/license';

export function CopyText({ label, text }: { label: string; text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => toast.error('没能复制，请手动选中文字')); };
  return <div className={css.copy}><code>{text}</code><Button size="s" icon={done ? Check : Copy} aria-label={`复制${label}`} onClick={copy}>{done ? '已复制' : '复制'}</Button></div>;
}

/** 需要重新对齐的动效片段 */
const misaligned = (draft: Draft, sequenceId: string, clips: readonly Clip[]): string[] => clips.filter((c) => realignGraphic(draft, sequenceId, c)).map((c) => c.id);

export function GraphicTab({ clips }: { clips: readonly Clip[] }) {
  const clip = clips[0]!, root = useRef<HTMLDivElement>(null), draft = useEditor((s) => s.committed), sequenceId = useEditor((s) => s.sequenceId);
  const saved = useEditor((s) => graphicOf(s.draft, clip)), edit = graphicStore((s) => editOf(s.edits, clip.id)), status = graphicStore((s) => s.status);
  useEffect(() => {
    void refreshStatus();
    // 用户多半是去终端里安装或启动服务，回来时自动更新状态
    const recheck = () => { if (!graphicStore.getState().status?.ready) void refreshStatus(); };
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, []);
  // 每段动效的参数都不同，换一段就从头看起
  useLayoutEffect(() => { root.current?.closest('[data-testid="inspector-body"]')?.scrollTo({ top: 0 }); }, []);
  const tracks = useEditor((s) => s.draft.tracks);
  const off = useMemo(() => ({ here: misaligned(draft, sequenceId, clips), all: misaligned(draft, sequenceId, (sequenceId === 'root' ? draft.tracks : draft.compounds[sequenceId]?.tracks ?? []).flatMap((t) => t.clips)) }), [draft, sequenceId, clips]);
  if (!saved) return null;
  // 状态还没查到时先当作可用，避免每次打开都闪一下
  const ready = status === undefined || status?.ready === true, g = edited(saved, edit), locked = tracks.some((t) => t.locked && t.clips.some((c) => c.id === clip.id));
  const refit = !edit && clips.length === 1 ? refitGraphic(draft, clip) : null;
  return (
    <>
      <div ref={root} className={css.tab} data-testid="graphic-tab">
        {!ready && <Setup />}
        {!edit && off.here.length > 0 && (
          <div className={css.notice} role="status">
            <CircleAlert size={14} /><span>口播剪过之后，画面里的时刻对不上了</span>
            <Button size="s" variant="primary" disabled={!ready || locked} onClick={() => off.here.forEach(realign)}>重新对齐</Button>
            {off.all.length > off.here.length && <Button size="s" disabled={!ready} onClick={() => off.all.forEach(realign)}>全部对齐（{off.all.length} 段）</Button>}
          </div>
        )}
        <AskAgent clip={clip} graphic={saved} />
        <div inert={!ready || locked} data-off={!ready || locked || undefined} className={css.params}>
          <Section title="参数">
            {g.params.length ? <GraphicParams clips={clips} graphic={g} timings={graphicTimings(draft, sequenceId, clip)} /> : <p className={shared.tip}>这段动效没有开放可调的参数，可以让 Agent 直接改代码。</p>}
          </Section>
          <Section title="画面">
            <Length clips={clips} graphic={g} />
            {refit && <div className={css.notice}><span>片段剪短过，结尾动画可能不完整</span><Button size="s" onClick={() => changeGraphic(clips, refit, { label: '按现在长度重做动效', now: true })}>按现在长度重做</Button></div>}
          </Section>
        </div>
      </div>
      <StatusBar clip={clip} edit={edit} ready={ready} />
    </>
  );
}

function Length({ clips, graphic }: { clips: readonly Clip[]; graphic: Graphic }) {
  return <Row label="画面时长" title="重新生成多长的画面，出场动画随之移到新的结尾"><span className={shared.note}>出场动画随结尾移动</span><span className={shared.spacer} /><NumberField label="画面时长" display="ms" value={graphic.durationMs} min={300} max={600_000} step={100} onCommit={(durationMs) => changeGraphic(clips, { props: {}, durationMs }, { label: '修改动效时长' })} /></Row>;
}

/** 还不能重新渲染时，说明缺什么、怎么补 */
function Setup() {
  const status = graphicStore((s) => s.status), [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { await refreshStatus(); } finally { setBusy(false); } };
  const again = <Button size="s" icon={RefreshCw} disabled={busy} onClick={() => void check()}>{busy ? '检查中' : '重新检查'}</Button>;
  if (!status) return <Card title="没有连上本机服务" action={again}><p>改参数要在你的电脑上重新生成画面。请确认运行 npm start 的终端还开着。播放和导出不受影响。</p></Card>;
  return (
    <Card title="安装 Remotion 后才能改参数" action={again}>
      <p>动效由 Remotion 生成，OpenCut 没有自带它。在终端里运行一次下面的命令，回到这里就能用。播放和导出不受影响。</p>
      <CopyText label="安装命令" text={status.install} />
      <p>Remotion 是第三方软件，有自己的授权条款，公司使用可能需要付费，安装前请先确认。<a href={LICENSE} target="_blank" rel="noreferrer">查看条款<ExternalLink size={11} /></a></p>
    </Card>
  );
}
const Card = ({ title, action, children }: { title: string; action: ReactNode; children: ReactNode }) => <section className={css.setup} aria-label={title}><header><h3>{title}</h3>{action}</header>{children}</section>;

const seconds = (ms: number): string => { const s = Math.max(1, Math.round(ms / 1000)); return s < 10 ? `${s} 秒` : s < 90 ? `${Math.ceil(s / 5) * 5} 秒` : `${Math.ceil(s / 60)} 分钟`; };
/** 参数改动到画面更新之间的状态 */
function StatusBar({ clip, edit, ready }: { clip: Clip; edit: GraphicEdit | undefined; ready: boolean }) {
  const still = graphicStore((s) => (s.still && s.still.key === edit?.key ? (s.still.url ? 'shown' : 'drawing') : null)), updated = graphicStore((s) => s.updated.includes(clip.id));
  if (!edit) {
    if (updated) return <div className={css.status} data-idle role="status"><div><span className={css.updated}><Check size={12} />画面已更新</span><Button size="s" icon={Play} onClick={() => void seekTimeline(clip.startMs).then(() => services().media.player.play())}>从头播放这段</Button></div></div>;
    return ready ? <div className={css.status} data-idle><span>改动后画面自动更新</span></div> : null;
  }
  const cancel = <Button size="s" onClick={() => discardEdit(edit.key)}>放弃改动</Button>;
  if (edit.stage === 'failed' || edit.stage === 'blocked') {
    const blocked = edit.stage === 'blocked', { error } = edit;
    return (
      <div className={css.status} data-error role="alert">
        <b>{blocked ? '还没有同意运行这段代码' : '画面没有更新'}</b>
        <p>{blocked ? '画面保持原样，改动先留在这里。' : `${error?.message ?? '渲染失败'}${error?.at ? `（${error.at}）` : ''}。${error?.hint ? `${error.hint}。` : ''}仍在使用原来的画面。`.replace(/。。/g, '。')}</p>
        <div>{cancel}{blocked ? <Button size="s" variant="primary" onClick={() => askTrust(edit.key)}>查看代码并决定</Button> : <Button size="s" variant="primary" icon={RefreshCw} onClick={() => retryEdit(edit.key)}>重试</Button>}</div>
      </div>
    );
  }
  const rendering = edit.stage === 'rendering', wait = still === 'drawing' ? '正在画预览，停手后更新整段' : still === 'shown' ? '已画出预览，停手后更新整段' : '停手后开始更新画面';
  return (
    <div className={css.status} role="status">
      <div><span>{rendering ? `正在更新画面 · ${edit.detail} ${Math.round(edit.ratio * 100)}%${edit.etaMs === null ? '' : ` · 约剩 ${seconds(edit.etaMs)}`}` : edit.stage === 'queued' ? '等前一段动效更新完' : wait}</span>{cancel}</div>
      <Progress value={rendering ? edit.ratio : 0} />
      {rendering && <small>{still === 'shown' ? '停在这一帧看到的已是改动后的样子，播放时仍是原来的画面' : '更新完成前仍播放原来的画面，可以继续剪辑'}</small>}
    </div>
  );
}

function AskAgent({ clip, graphic }: { clip: Clip; graphic: Graphic }) {
  const title = useEditor((s) => ('assetId' in clip ? s.draft.assets[clip.assetId]?.name ?? '' : ''));
  return (
    <Section title="让 Agent 改" actions={<Button size="s" variant="ghost" onClick={() => viewSource(title, graphic.files)}>查看代码</Button>}>
      <WishBox label="想怎么改" placeholder="换样式、改动作、加内容，说说想要的效果" prompt={(wish) => editPrompt(clip.id, title, wish)} />
    </Section>
  );
}
