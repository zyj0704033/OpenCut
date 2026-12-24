import { Check, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog, Field, IconButton, Input, Section, Select, Spinner, openDialog, toast } from '@/ui';
import { createProvider } from '../assistant/providers.ts';
import { megabytes } from '../jobs.ts';
import { routeOf } from '../net.ts';
import { mattes } from '../matte.ts';
import { ASR_MODELS, MODELS, modelSize, type ModelInfo } from '../models/registry.ts';
import { cachedFiles, modelUrl, removeCached } from '../models/store.ts';
import { PRESETS, aiSettings, choosePreset, saveConnection, type AiSettings, type Connection } from '../settings.ts';
import css from './ai.module.css';

export const openAiSettings = (): void => { openDialog((close) => <SettingsDialog onClose={close} />); };

function SettingsDialog({ onClose }: { onClose(): void }) {
  const settings = aiSettings();
  const [c, setC] = useState<Connection>(settings.connection), [host, setHost] = useState(settings.modelHost);
  const [models, setModels] = useState<string[]>([]), [state, setState] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'error'; text: string }>({ kind: 'idle', text: '' });
  const preset = PRESETS.find((p) => p.id === c.preset)!;
  const change = (p: Partial<Connection>) => { setC({ ...c, ...p }); setState({ kind: 'idle', text: '' }); };
  const valid = /^https?:\/\/\S+/.test(c.baseUrl.trim());
  const loadModels = async () => {
    setState({ kind: 'busy', text: '正在读取模型列表' });
    try {
      const list = await (await createProvider(c)).listModels(AbortSignal.timeout(20_000));
      setModels(list);
      // 预设的模型名可能已更新换代：没改过又不在列表里时，换成名字最接近的
      const stale = list.length > 0 && !list.includes(c.model) && (!c.model || c.model === preset.model);
      const near = (name: string) => c.model.split(/[-:/.]/).filter((part) => part && name.includes(part)).length;
      const model = stale ? list.reduce((best, m) => (near(m) > near(best) ? m : best)) : c.model;
      if (stale) setC({ ...c, model });
      const via = routeOf(c.baseUrl) === 'proxy' ? '（经本机转发）' : '';
      setState({ kind: 'ok', text: !list.length ? `连接成功${via}` : stale && c.model ? `连接成功${via}，已改用 ${model}` : `连接成功${via}，有 ${list.length} 个可用模型` });
    } catch (e) { setState({ kind: 'error', text: e instanceof Error && e.name === 'TimeoutError' ? '连接超时' : e instanceof Error ? e.message : String(e) }); }
  };
  const save = () => {
    const trimmed = host.trim();
    if (trimmed && !/^(https?:\/\/|\/)/.test(trimmed)) { toast.error('模型下载地址应以 https:// 或 / 开头'); return; }
    saveConnection({ ...c, baseUrl: c.baseUrl.trim(), apiKey: c.apiKey.trim(), model: c.model.trim() });
    settings.set({ modelHost: trimmed });
    onClose();
  };
  return (
    <Dialog title="AI 设置" width={520} onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={save}>保存</Button></>}>
      <div className={css.settings}>
        <h3>大模型</h3>
        <p>用于 AI 助手、字幕校对和翻译。密钥只保存在这台电脑的浏览器里，不会写进草稿。对话时会把时间线摘要、文稿和用到的画面发给所选服务，素材文件本身不会上传。</p>
        <Field label="服务商"><Select label="服务商" value={c.preset} options={PRESETS.map((p) => ({ value: p.id, label: p.name }))} onChange={(id) => { setC(choosePreset(id)); setModels([]); setState({ kind: 'idle', text: '' }); }} /></Field>
        {c.preset === 'custom' && <Field label="接口类型"><Select label="接口类型" value={c.kind} options={[{ value: 'openai', label: '兼容 OpenAI' }, { value: 'anthropic', label: '兼容 Anthropic' }]} onChange={(kind) => change({ kind })} /></Field>}
        <Field label="接口地址"><Input aria-label="接口地址" value={c.baseUrl} placeholder="https://…" onChange={(e) => change({ baseUrl: e.target.value })} /></Field>
        <Field label="密钥"><Input aria-label="密钥" type="password" autoComplete="off" value={c.apiKey} placeholder="API Key" onChange={(e) => change({ apiKey: e.target.value })} />
          {preset.keyUrl && <a className={css.link} href={preset.keyUrl} target="_blank" rel="noreferrer">获取<ExternalLink size={11} /></a>}</Field>
        <Field label="模型">
          <Input aria-label="模型" value={c.model} placeholder="模型名称" onChange={(e) => change({ model: e.target.value })} />
          {models.length > 0 && <div className={css.modelPick}><Select label="选择模型" value={models.includes(c.model) ? c.model : null} placeholder="选择" options={models.map((m) => ({ value: m, label: m }))} onChange={(model) => setC({ ...c, model })} /></div>}
        </Field>
        {preset.hint && <p className={css.hint}>{preset.hint}</p>}
        <div className={css.test}><Button icon={RefreshCw} disabled={!valid || state.kind === 'busy'} onClick={() => void loadModels()}>测试连接并读取模型</Button>
          {state.kind === 'busy' && <Spinner />}{state.kind === 'ok' && <Check size={14} color="var(--success)" />}<span data-kind={state.kind} role={state.kind === 'error' ? 'alert' : undefined}>{state.text}</span></div>
      </div>
      <Section title="本机智能模型" defaultOpen={false}>
        <p className={css.hint}>字幕识别、抠像、朗读都在这台电脑上运行，首次使用时下载模型，之后离线可用。</p>
        <Field label="字幕识别"><Select label="字幕识别模型" value={settings.asrModel} options={ASR_MODELS.map((m) => ({ value: m.id, label: `${m.label} · ${megabytes(modelSize(MODELS[m.id]))}` }))} onChange={(asrModel: AiSettings['asrModel']) => settings.set({ asrModel })} /></Field>
        <Field label="下载地址"><Input aria-label="模型下载地址" value={host} placeholder="自动选择（huggingface.co / hf-mirror.com）" onChange={(e) => setHost(e.target.value)} /></Field>
        <ModelList />
      </Section>
    </Dialog>
  );
}

function ModelList() {
  const [files, setFiles] = useState<Map<string, number> | null>(null);
  const refresh = () => void cachedFiles().then(setFiles);
  useEffect(refresh, []);
  if (!files) return <Spinner />;
  const size = (m: ModelInfo) => [...files].reduce((n, [url, bytes]) => n + (url.startsWith(modelUrl(m.repo, '')) ? bytes : 0), 0);
  const ready = (m: ModelInfo) => Object.keys(m.files).some((f) => files.has(modelUrl(m.repo, f)));
  return (
    <div className={css.models}>
      {Object.values(MODELS as Record<string, ModelInfo>).map((m) => (
        <div key={m.id}><div><strong>{m.name}</strong><span>{m.use} · {m.license}</span></div>
          {ready(m) ? <><em>{megabytes(size(m))}</em><IconButton icon={Trash2} size="s" label={`删除${m.name}`} onClick={() => void removeCached(m.repo).then(refresh)} /></> : <em>{`未下载 · ${megabytes(modelSize(m))}`}</em>}</div>
      ))}
      <Button size="s" variant="ghost" onClick={() => void mattes.clear().then(() => toast.success('已清除抠像缓存'))}>清除抠像缓存</Button>
    </div>
  );
}
