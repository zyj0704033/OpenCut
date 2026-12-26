import type { RenderOptions } from '@/contracts';
import { boxCorners, clipBox, isPictureClip, toBoxSpace, type Asset, type Scene, type SceneItem, type SceneLayer } from '@opencut/core';

/** 素材本身没有透明像素：不带透明通道的视频和 JPEG */
const isSolid = (asset: Asset | null): boolean => asset !== null && ((asset.type === 'video' && !asset.hasAlpha) || (asset.type === 'image' && asset.mimeType === 'image/jpeg'));

/** 该图层完整盖住画布且处处不透明，其下的一切都看不见 */
export function hidesBelow(layer: SceneLayer, scene: Scene, hidden?: ReadonlySet<string>): boolean {
  const { clip, asset } = layer;
  if ((clip.type !== 'video' && clip.type !== 'image') || !isSolid(asset) || hidden?.has(clip.id)) return false;
  if (clip.opacity < 1 || clip.blendMode !== 'normal' || layer.animations.length || clip.chromaKey || clip.cutout || clip.masks.some((m) => m.enabled) || clip.effects.some((e) => e.enabled)) return false;
  if (!asset!.width || !asset!.height) return false;
  const box = clipBox(clip, scene, { width: asset!.width, height: asset!.height });
  // 允许一个浮点误差，恰好铺满也算
  return boxCorners({ cx: scene.width / 2, cy: scene.height / 2, width: scene.width, height: scene.height, rotation: 0 })
    .every((p) => { const q = toBoxSpace(box, p); return Math.abs(q.x) <= box.width / 2 + 1e-3 && Math.abs(q.y) <= box.height / 2 + 1e-3; });
}

const PLAIN: Scene['background'] = { type: 'color', color: '#000000' };
/** 最上面那个盖住整幅画面的图层的位置；没有为 -1。solid 判断该图层的画面是否已经可用，没到的帧不能当作遮挡 */
export const coverIndex = (scene: Scene, hidden?: ReadonlySet<string>, solid: (l: SceneLayer) => boolean = () => true): number =>
  scene.items.findLastIndex((item) => item.kind === 'layer' && hidesBelow(item.layer, scene, hidden) && solid(item.layer));
/** 去掉看不见的图层与背景，它们的素材也就不必解码和上传 */
export function visibleScene(scene: Scene, hidden?: ReadonlySet<string>, solid: (l: SceneLayer) => boolean = () => true): Scene {
  const start = coverIndex(scene, hidden, solid);
  // 同一图层可能既是正文又是虚化背景的来源，替换后仍须是同一个对象
  const replaced = new Map<SceneLayer, SceneLayer>();
  const inside = (l: SceneLayer): SceneLayer => {
    if (!l.children) return l;
    let next = replaced.get(l);
    if (!next) replaced.set(l, (next = { ...l, children: visibleScene(l.children, hidden, solid) }));
    return next;
  };
  const seen = (item: SceneItem): boolean => item.kind === 'transition' || !hidden?.has(item.layer.clip.id) && !(isPictureClip(item.layer.clip) && item.layer.clip.opacity <= 0);
  const items = (start > 0 ? scene.items.slice(start) : scene.items).filter(seen);
  const nested = items.some((i) => (i.kind === 'layer' ? i.layer.children : i.from.children ?? i.to.children));
  if (start < 0 && items.length === scene.items.length && !nested) return scene;
  return {
    ...scene,
    ...(start >= 0 ? { background: scene.background && PLAIN, backgroundLayer: null } : { backgroundLayer: scene.backgroundLayer && inside(scene.backgroundLayer) }),
    items: nested ? items.map((i) => (i.kind === 'layer' ? { ...i, layer: inside(i.layer) } : { ...i, from: inside(i.from), to: inside(i.to) })) : items,
  };
}
/** 见 RenderOptions 的 settled 与 stand：取片段中段的样子，去掉出入场；用图片代替片段的画面 */
export function settle(scene: Scene, { settled, stand }: Pick<RenderOptions, 'settled' | 'stand'>): Scene {
  if (stand && Math.abs(stand.timeMs - scene.timeMs) <= 1) {
    const swap = (l: SceneLayer): SceneLayer => (l.clip.id === stand.clipId && l.clip.type === 'video' ? { ...l, asset: stand.asset, sourceMs: 0 } : l);
    scene = { ...scene, items: scene.items.map((i) => (i.kind === 'layer' ? { ...i, layer: swap(i.layer) } : { ...i, from: swap(i.from), to: swap(i.to) })) };
  }
  if (!settled || Math.abs(settled.timeMs - scene.timeMs) > 1) return scene;
  return { ...scene, items: scene.items.map((i) => (i.kind === 'layer' && settled.clipIds.has(i.layer.clip.id) ? { ...i, layer: { ...i.layer, localMs: i.layer.clip.durationMs / 2, animations: [] } } : i)) };
}
