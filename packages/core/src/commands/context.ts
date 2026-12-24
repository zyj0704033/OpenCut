import type { ResourceCatalog } from '../catalog/catalog.ts';
import { audioAssetOf, type ResourceKind, type ResourceOf, type ParamDef } from '../catalog/types.ts';
import { CommandError, type ErrorCode } from '../errors.ts';
import { current, isDraft } from 'immer';
import { ROOT, type Asset, type Clip, type Compound, type Draft, type Params, type Sequence, type Track } from '../schema/index.ts';
import { findClip, findTrack, getSequence, type ClipLocation } from '../scene.ts';

/** right 为切出的右段，可直接修改 */
export interface Cut { atMs: number; right: Clip }

/** 命令执行环境。draft 是可直接修改的草稿代理，任一命令抛错则整批丢弃。 */
export class CommandContext {
  readonly draft: Draft;
  readonly catalog: ResourceCatalog;
  /** 命令已自行处理联动位移（如整体波纹删除），跳过自动联动 */
  linkageHandled = false;
  /** 本命令切开过的片段：左段 ID → 切点（切开时的时间线时刻）与右段。联动与声画归属据此跟到右段 */
  readonly cuts = new Map<string, Cut[]>();
  private index: Map<string, [sequenceId: string, trackId: string, index: number]> | null = null;

  constructor(draft: Draft, catalog: ResourceCatalog) { this.draft = draft; this.catalog = catalog; }

  newId(prefix: string): string { return `${prefix}_${this.draft.nextId++}`; }
  get fps(): number { return this.draft.canvas.fps; }

  fail(code: ErrorCode, message: string, path = '', hint?: string): never {
    throw new CommandError(code, message, path, hint);
  }

  sequence(id: string = ROOT, path = 'sequenceId'): Sequence {
    return getSequence(this.draft, id) ?? this.fail('NOT_FOUND', `时间线 ${id} 不存在`, path, `使用 "${ROOT}" 表示主时间线，或传复合片段 ID：${Object.keys(this.draft.compounds).join(', ') || '（当前没有）'}`);
  }
  asset(id: string, path = 'assetId'): Asset {
    return this.draft.assets[id] ?? this.fail('NOT_FOUND', `素材 ${id} 不存在`, path, `现有素材：${sample(Object.keys(this.draft.assets))}`);
  }
  /** 内置音乐、音效对应的素材，草稿里没有就登记一份 */
  audioResource(id: string, path = 'assetId'): Asset {
    const found = Object.values(this.draft.assets).find((a) => a.source.kind === 'resource' && a.source.resourceId === id);
    const known = this.catalog.getOf('music', id);
    // 旧草稿或外部登记的配乐可能缺节拍，用到时补上
    if (found) { if (known && !found.analysis?.beatsMs?.length) found.analysis = { ...audioAssetOf(known).analysis, ...found.analysis }; return found; }
    const r = this.catalog.getOf('music', id) ?? this.catalog.getOf('sfx', id) ?? this.fail('NOT_FOUND', `没有音乐或音效 ${id}`, path, '用 search_resources 查找，kind 为 music 或 sfx');
    const assetId = this.newId('asset');
    this.draft.assets[assetId] = { ...audioAssetOf(r), id: assetId, folder: '', addedAtMs: 0 };
    return this.draft.assets[assetId]!;
  }
  /** 素材 ID，或 music_ / sfx_ 开头的内置资源 ID。无论从哪条命令加入，配乐都带上时长与节拍 */
  playable(id: string, path = 'assetId'): Asset {
    return this.draft.assets[id] ?? (/^(music|sfx)_/.test(id) ? this.audioResource(id, path) : this.asset(id, path));
  }
  compound(id: string): Compound { return this.draft.compounds[id] ?? this.fail('NOT_FOUND', `复合片段内容 ${id} 不存在`); }
  /** 只读地找片段 */
  find(id: string, path = 'clipId'): ClipLocation {
    return this.locate(id) ?? findClip(this.draft, id) ?? this.fail('NOT_FOUND', `片段 ${id} 不存在`, path, `现有片段：${sample(this.draft.tracks.flatMap((t) => t.clips.map((c) => c.id)))}`);
  }
  /** 按命令开始时的位置直接取，位置变了再查找。批量操作上千个片段时避免逐个遍历 */
  private locate(id: string): ClipLocation | undefined {
    if (!this.index) {
      const plain = isDraft(this.draft) ? current(this.draft) : this.draft;
      this.index = new Map();
      for (const [sequenceId, { tracks }] of [[ROOT, plain] as const, ...Object.entries(plain.compounds)]) for (const t of tracks) t.clips.forEach((c, i) => this.index!.set(c.id, [sequenceId, t.id, i]));
    }
    const at = this.index.get(id), tracks = at && getSequence(this.draft, at[0])?.tracks;
    if (!tracks) return undefined;
    const trackIndex = tracks.findIndex((t) => t.id === at[1]), track = tracks[trackIndex], clip = track?.clips[at[2]];
    return track && clip?.id === id ? { sequenceId: at[0], track, trackIndex, clip, index: at[2] } : undefined;
  }
  /** 找到要修改的片段，所在轨道锁定则报错 */
  edit(id: string, path = 'clipId'): ClipLocation {
    const found = this.find(id, path);
    if (found.track.locked) this.fail('LOCKED', `片段 ${id} 所在轨道 ${found.track.id} 已锁定`, path, '先用 update_track 解锁，或换一个片段');
    return found;
  }
  editTrack(id: string, path = 'trackId'): { sequenceId: string; track: Track; index: number } {
    const found = findTrack(this.draft, id) ?? this.fail('NOT_FOUND', `轨道 ${id} 不存在`, path, `现有轨道：${sample(this.draft.tracks.map((t) => `${t.id}(${t.type}${t.main ? ',主轨' : ''})`))}`);
    if (found.track.locked) this.fail('LOCKED', `轨道 ${id} 已锁定`, path, '先用 update_track 解锁');
    return found;
  }
  /** 类型检查 */
  expect<C extends Clip>(clip: Clip, guard: (c: Clip) => c is C, what: string, path = 'clipId'): C {
    return guard(clip) ? clip : this.fail('TYPE_MISMATCH', `${clip.id} 是${CLIP_LABELS[clip.type]}片段，不支持${what}`, path, '换用合适类型的片段');
  }

  resource<K extends ResourceKind>(kind: K, id: string, path = 'resourceId'): ResourceOf<K> {
    const found = this.catalog.getOf(kind, id);
    if (found) return found;
    const near = this.catalog.search({ kind, text: id.replace(/^[a-z]+_/, '').replace(/_/g, ' '), limit: 5 });
    const options = (near.length ? near : this.catalog.list(kind).slice(0, 8)).map((r) => `${r.id}(${r.name})`);
    return this.fail('UNKNOWN_RESOURCE', `没有 ID 为 ${id} 的${KIND_LABELS[kind]}`, path, `可用：${options.join(', ') || '无'}；用 search_resources 查找更多`);
  }
  /** 校验资源参数；只接受已定义的键 */
  params(defs: readonly ParamDef[] | undefined, input: Params, path = 'params'): Params {
    const out: Params = {};
    for (const [key, value] of Object.entries(input)) {
      const def = defs?.find((d) => d.key === key);
      if (!def) this.fail('INVALID_PARAMS', `没有名为 ${key} 的参数`, `${path}.${key}`, `可用参数：${defs?.map((d) => d.key).join(', ') || '无'}`);
      if (def.type === 'number' && (typeof value !== 'number' || value < def.min || value > def.max)) this.fail('OUT_OF_RANGE', `${def.label} 需为 ${def.min} 到 ${def.max} 的数字`, `${path}.${key}`);
      if (def.type === 'boolean' && typeof value !== 'boolean') this.fail('INVALID_PARAMS', `${def.label} 需为布尔值`, `${path}.${key}`);
      if (def.type === 'color' && (typeof value !== 'string' || !/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(value))) this.fail('INVALID_PARAMS', `${def.label} 需为 #RRGGBB 颜色`, `${path}.${key}`);
      if (def.type === 'select' && !def.options.some((o) => o.value === value)) this.fail('INVALID_PARAMS', `${def.label} 取值无效`, `${path}.${key}`, `可选：${def.options.map((o) => o.value).join(', ')}`);
      out[key] = value;
    }
    return out;
  }
}

const sample = (list: string[]) => (list.length ? list.slice(0, 20).join(', ') + (list.length > 20 ? ` 等 ${list.length} 个` : '') : '（无）');

export const CLIP_LABELS: Record<Clip['type'], string> = {
  video: '视频', image: '图片', compound: '复合', audio: '音频', text: '文字', sticker: '贴纸', effect: '特效', filter: '滤镜', adjustment: '调节',
};
export const TRACK_LABELS: Record<Track['type'], string> = {
  video: '视频', audio: '音频', text: '文字', sticker: '贴纸', effect: '特效', filter: '滤镜', adjustment: '调节',
};
export const KIND_LABELS: Record<ResourceKind, string> = {
  filter: '滤镜', effect: '特效', transition: '转场', animation: '动画', mask: '蒙版', sticker: '贴纸', textStyle: '花字', textTemplate: '文字模板',
  font: '字体', music: '音乐', sfx: '音效', voiceEffect: '变声', speedCurve: '曲线变速', projectTemplate: '成片模板',
};
