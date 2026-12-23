import {
  ClipSchema, DraftSchema, SCHEMA_VERSION, type Asset, type Canvas, type Clip, type ClipType, type Draft,
} from './schema/index.ts';
import { RATIO_VALUES, canvasSizeForAspect } from './geometry.ts';
import type { z } from 'zod';
import { freeze } from 'immer';

export interface NewDraftOptions { id: string; name?: string; createdAtMs?: number; ratio?: Canvas['ratio']; fps?: number }
/** 空草稿：只有一条空主轨。 */
export function createDraft(options: NewDraftOptions): Draft {
  const aspect = RATIO_VALUES[options.ratio ?? ''];
  return freeze(DraftSchema.parse({
    schemaVersion: SCHEMA_VERSION, id: options.id, name: options.name ?? '未命名草稿', createdAtMs: options.createdAtMs ?? 0, nextId: 2,
    canvas: { ratio: options.ratio ?? 'original', fps: options.fps ?? 30, ...(aspect ? canvasSizeForAspect(aspect) : {}) },
    tracks: [{ id: 'track_1', type: 'video', main: true }],
  }), true);
}

type ClipInput<T extends ClipType> = Extract<z.input<typeof ClipSchema>, { type: T }>;
/** 用默认值补全一个片段对象 */
export function makeClip<T extends ClipType>(input: ClipInput<T>): Extract<Clip, { type: T }> {
  return ClipSchema.parse(input) as Extract<Clip, { type: T }>;
}

export const DEFAULT_DURATION_MS = { image: 5000, text: 3000, sticker: 3000, effect: 3000, filter: 3000, adjustment: 3000, freeze: 3000 } as const;
export const isPlayableAsset = (a: Asset): boolean => a.type === 'video' || a.type === 'image' || a.type === 'audio';
