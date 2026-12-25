import type { Graphic } from '../../../core/src/schema/graphic.ts';

/** 网页与本机服务之间关于动效渲染的约定。只接受本机、同源的页面 */
export const GRAPHIC_PATH = '/api/graphic/';

/** GET status */
export interface GraphicStatus {
  /** 工作区里装好了 Remotion，可以渲染 */
  ready: boolean;
  /** 工作区目录，如 /Users/x/.opencut/graphics */
  workspace: string;
  version: string | null;
  /** 没装好时给用户的安装命令，粘贴即可 */
  install: string;
}
/** 渲染的内容。engineVersion 由服务填写 */
export type GraphicSource = Omit<Graphic, 'engineVersion'>;
export interface GraphicRequest {
  graphic: GraphicSource;
  /** 用户同意运行这份代码 */
  trust?: boolean;
  /** 只渲染这些时刻的静图（相对动效开头的毫秒，最多 12 个），用于检查，返回 stills */
  stillsMs?: number[];
}
/** POST render，正文为 GraphicRequest。返回 NDJSON；页面断开即取消 */
export type GraphicEvent =
  | { type: 'progress'; stage: 'prepare' | 'bundle' | 'render' | 'encode'; ratio: number }
  /** 代码没有在这台电脑上确认过；用户同意后带 trust: true 重发 */
  | { type: 'untrusted' }
  /** 用 GET /api/graphic/file/<id> 取回一次。stats 为实际耗时，logs 为代码里 console 的输出 */
  | { type: 'done'; file: string; graphic: Graphic; stats?: GraphicStats; logs?: string[] }
  /** 透明背景的 PNG，base64，与 stillsMs 一一对应 */
  | { type: 'stills'; images: string[]; stats?: GraphicStats; logs?: string[] }
  | { type: 'failed'; message: string; hint?: string; /** 源码里的位置，如 index.tsx:12 */ at?: string };
export interface GraphicStats { totalMs: number; bundleMs: number; renderMs: number; frames: number; /** 沿用了上次的打包结果 */ reused: boolean }
