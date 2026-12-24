import { checkInvariants } from './commands/normalize.ts';
import { DraftSchema, SCHEMA_VERSION, type Draft } from './schema/index.ts';
import { freeze } from 'immer';

type Json = Record<string, unknown>;
/** 键为旧版本号，函数把该版本升级到下一版本。改动 schema 且旧数据不能直接解析时，在此登记并加一条测试。 */
export const migrations: Record<number, (draft: Json) => Json> = {
  // 0：里程碑前的草稿没有 schemaVersion、settings 等字段，默认值即可补齐
  0: (draft) => ({ ...draft, schemaVersion: 1 }),
  // 1：单个 mask 变为 masks 数组，关键帧路径随之改写；旧转场没有声音淡化，保持原来听到的效果
  1: (draft) => {
    let nextId = typeof draft.nextId === 'number' ? draft.nextId : 1;
    const clip = (c: Json): Json => {
      const { mask, transition, keyframes = {}, ...rest } = c, out: Json = { ...rest };
      if ('transition' in c) out.transition = transition ? { ...(transition as Json), audioCrossfade: false } : null;
      const id = mask ? `mask_${nextId++}` : null;
      if (mask) out.masks = [{ ...(mask as Json), id }];
      out.keyframes = Object.fromEntries(Object.entries(keyframes as Json).flatMap(([path, frames]) => (!path.startsWith('mask.') ? [[path, frames]] : id ? [[`masks.${id}.${path.slice(5)}`, frames]] : [])));
      return out;
    };
    const tracks = (list: unknown) => (Array.isArray(list) ? list.map((t: Json) => ({ ...t, ...(Array.isArray(t.clips) ? { clips: t.clips.map((c: Json) => clip(c)) } : {}) })) : list);
    const compounds = Object.fromEntries(Object.entries((draft.compounds ?? {}) as Record<string, Json>).map(([id, c]) => [id, { ...c, tracks: tracks(c.tracks) }]));
    return { ...draft, tracks: tracks(draft.tracks), compounds, nextId, schemaVersion: 2 };
  },
};

export class DraftLoadError extends Error {
  readonly reason: 'invalid' | 'newer';
  constructor(reason: 'invalid' | 'newer', message: string) { super(message); this.name = 'DraftLoadError'; this.reason = reason; }
}

/** 解析任意版本的草稿 JSON（对象或字符串），升级到当前版本并校验。失败抛 DraftLoadError。 */
export function parseDraft(input: unknown): Draft {
  let data: unknown = input;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch { throw new DraftLoadError('invalid', '草稿不是有效的 JSON'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DraftLoadError('invalid', '草稿格式不正确');
  let draft = data as Json;
  let version = typeof draft.schemaVersion === 'number' ? draft.schemaVersion : 0;
  if (version > SCHEMA_VERSION) throw new DraftLoadError('newer', `草稿由更新的版本创建（v${version}），请升级后打开`);
  while (version < SCHEMA_VERSION) {
    const migrate = migrations[version];
    if (!migrate) throw new DraftLoadError('invalid', `缺少从 v${version} 升级的方法`);
    draft = migrate(draft);
    version = draft.schemaVersion as number;
  }
  const parsed = DraftSchema.safeParse(draft);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new DraftLoadError('invalid', `草稿字段 ${issue.path.map(String).join('.')} 无效：${issue.message}`);
  }
  const problem = checkInvariants(parsed.data);
  if (problem) throw new DraftLoadError('invalid', `草稿内容有误：${problem}`);
  return freeze(parsed.data, true);
}
export const serializeDraft = (draft: Draft, pretty = false): string => JSON.stringify(draft, null, pretty ? 2 : undefined);
