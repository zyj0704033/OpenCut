import { checkInvariants } from './commands/normalize.ts';
import { DraftSchema, SCHEMA_VERSION, type Draft } from './schema/index.ts';
import { freeze } from 'immer';

type Json = Record<string, unknown>;
/** 键为旧版本号，函数把该版本升级到下一版本。改动 schema 且旧数据不能直接解析时，在此登记并加一条测试。 */
export const migrations: Record<number, (draft: Json) => Json> = {
  // 0：里程碑前的草稿没有 schemaVersion、settings 等字段，默认值即可补齐
  0: (draft) => ({ ...draft, schemaVersion: 1 }),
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
