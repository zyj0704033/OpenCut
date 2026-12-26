import type { Asset, Draft, Params, ResourceCatalog, SceneLayer, Size, StickerClip, TextClip } from '@opencut/core';
import type { AssetFiles } from './storage.ts';
import type { FrameSource, MediaFrame } from './media.ts';
import type { FaceProvider } from './motion.ts';

// ---------- 渲染器（A 实现；B 的播放与导出、D 的封面、F 的看图都通过它出画面） ----------

export interface RenderOptions {
  /** 不画这些片段，例如正在画布上直接编辑的文字 */
  hiddenClipIds?: ReadonlySet<string>;
  /** 停在这一刻时，把这些文字当作入场已经完成来画：刚添加的动画文字在开头是看不见的 */
  settled?: { clipIds: ReadonlySet<string>; timeMs: number };
  /** 停在这一刻时，这个片段先用给定的图片代替：动效改了参数、整段画面还没更新时先看这一帧 */
  stand?: { clipId: string; timeMs: number; asset: Asset };
  /** 对比原图：跳过滤镜、调色和特效 */
  bypassLooks?: boolean;
}
export interface Renderer {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  /** 输出像素尺寸；画布宽高比与草稿一致，由调用方保证 */
  resize(width: number, height: number): void;
  /** 精确渲染：等齐素材帧、字体、抠像再画。并发调用按顺序执行 */
  render(draft: Draft, sequenceId: string, timeMs: number, options?: RenderOptions): Promise<void>;
  /** 实时渲染：用当前可得的帧立即画。返回是否所有图层都已就绪 */
  renderNow(draft: Draft, sequenceId: string, timeMs: number, options?: RenderOptions): boolean;
  /** 读取上次输出中某像素，左上为原点 */
  readPixel(x: number, y: number): [number, number, number, number];
  /** WebGL 上下文丢失后会自动恢复，恢复完成时回调，调用方应重画 */
  onRestored(listener: () => void): () => void;
  dispose(): void;
}
export interface RendererDeps {
  frames: FrameSource;
  content: ContentRenderer;
  mattes: MatteProvider;
  /** 仅当片段的 beauty 有非零项时才请求 */
  faces: FaceProvider;
  files: AssetFiles;
  catalog: ResourceCatalog;
}
export interface RenderEngine {
  /** 不依赖 DOM，可在 Worker 中使用。画布必须未取过上下文 */
  createRenderer(canvas: HTMLCanvasElement | OffscreenCanvas, deps: RendererDeps): Renderer;
  /** 资源面板缩略图：把 filter/effect/transition/animation(picture)/mask 资源作用于示例画面，画到 target。progress 0..1。不认识的资源返回 false */
  drawPreview(resourceId: string, params: Params, target: HTMLCanvasElement, progress: number): boolean;
}

// ---------- 文字与贴纸栅格化（E 实现，A 消费；D 用 measure 画手柄） ----------

/** 一张待合成的位图（预乘 alpha）。片段的位置、缩放、旋转、不透明度、混合模式由渲染器负责，不要画进位图。 */
export interface RasterLayer {
  source: ImageBitmap | OffscreenCanvas | HTMLCanvasElement;
  /** 位图像素尺寸 */
  width: number;
  height: number;
  /** 位图像素 / 画布像素（scale=1 时）。放大的文字应提高它以保持清晰 */
  resolution: number;
  /** 内容框中心在位图中的像素位置；位图可大于内容框以容纳描边、阴影、动画位移 */
  originX: number;
  originY: number;
  /** 相同 key 表示像素未变，可复用纹理 */
  key: string;
}
export interface ContentRenderer {
  /** 加载所需字体与图形。layers 为当前场景中的文字与贴纸 */
  prepare(draft: Draft, layers: readonly SceneLayer<TextClip | StickerClip>[]): Promise<void>;
  /** 画某一时刻的内容。文字的入场/出场/循环动画、逐词高亮在此完成；贴纸只处理自身的动态，入出场动画由渲染器处理。未就绪时返回 null。
   *  view 为渲染输出尺寸，用于决定 resolution */
  render(draft: Draft, layer: SceneLayer<TextClip | StickerClip>, view: Size): RasterLayer | null;
  /** scale=1 时内容框的画布像素尺寸，传给 core 的 clipBox */
  measure(draft: Draft, clip: TextClip | StickerClip): Size;
}

// ---------- 智能抠像遮罩（F 实现，A 消费） ----------

export interface MatteRequest { clipId: string; frame: MediaFrame; target: 'person' | 'foreground'; /** 画面所属的素材。渲染的可能不是当前打开的草稿，因此给出素材本身而不只是 ID */ asset: Asset; sourceMs: number }
/** 返回的遮罩与 frame 的显示方向一致（rotation 恒为 0），R 通道为前景不透明度，分辨率可低于画面 */
export interface MatteProvider {
  getMatte(request: MatteRequest): Promise<MediaFrame | null>;
  peekMatte(request: MatteRequest): MediaFrame | null;
}
