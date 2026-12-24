import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { isLocalUrl } from './net.ts';
import type { AsrModel } from './models/registry.ts';

export type ProviderKind = 'openai' | 'anthropic';
export interface Connection {
  /** 预设 ID，自定义为 custom */
  preset: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
}
export interface Preset { id: string; name: string; kind: ProviderKind; baseUrl: string; model: string; keyUrl?: string; /** 显示在设置里的注意事项 */ hint?: string }
/** 常用服务商；凡是兼容 OpenAI 或 Anthropic 接口的都可以用「自定义」接入 */
export const PRESETS: Preset[] = [
  { id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', keyUrl: 'https://platform.deepseek.com/api_keys', hint: 'deepseek-flash 能看画面；deepseek-v4-pro 只能读文字。' },
  { id: 'anthropic', name: 'Claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-6', keyUrl: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.3-astra', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'qwen', name: '通义千问', kind: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', keyUrl: 'https://bailian.console.aliyun.com/' },
  { id: 'kimi', name: 'Kimi', kind: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3.1-pro', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'ollama', name: '本机 Ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: '', hint: '请选支持工具调用的模型，并把上下文长度设为 64K 以上，否则助手看不到完整的时间线。' },
  { id: 'custom', name: '自定义', kind: 'openai', baseUrl: '', model: '' },
];

export interface AiSettings {
  connection: Connection;
  /** 切换服务商时记住各自的填写内容 */
  saved: Record<string, Connection>;
  /** 模型下载地址，空为自动选择 */
  modelHost: string;
  asrModel: AsrModel['id'];
  voice: string;
  /** 提问时附上播放头处的画面，让能看图的模型知道用户在看什么 */
  sendFrame: boolean;
  set(patch: Partial<Omit<AiSettings, 'set'>>): void;
}
const fromPreset = ({ id, kind, baseUrl, model }: Preset): Connection => ({ preset: id, kind, baseUrl, model, apiKey: '' });
/** 只存在本机 localStorage：密钥不进草稿、不进导出文件 */
export const aiSettings = create<AiSettings>()(persist((set) => ({
  connection: fromPreset(PRESETS[0]!), saved: {}, modelHost: '', asrModel: 'whisper-small', voice: 'zf_001', sendFrame: true,
  set: (patch) => set(patch),
}), { name: 'opencut-ai', version: 1, storage: createJSONStorage(() => (typeof localStorage === 'undefined' ? { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } : localStorage)) }));

export function choosePreset(id: string): Connection {
  const { connection, saved } = aiSettings.getState();
  return id === connection.preset ? connection : saved[id] ?? fromPreset(PRESETS.find((p) => p.id === id) ?? PRESETS.at(-1)!);
}
export function saveConnection(connection: Connection): void {
  const { saved, set } = aiSettings.getState();
  set({ connection, saved: { ...saved, [connection.preset]: connection } });
}
/** 是否填齐了可以对话的配置；本机服务不要求密钥 */
export const isConnected = (c: Connection = aiSettings.getState().connection): boolean => Boolean(c.baseUrl && c.model && (c.apiKey || isLocalUrl(c.baseUrl)));
