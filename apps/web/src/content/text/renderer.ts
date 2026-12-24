import type { Draft, SceneLayer, Size, TextClip } from '@opencut/core';
import { buildTemplate, type BuiltTemplate } from '../templates/kit.ts';
import { templates } from '../templates/index.ts';
import { animationReach, applyAnimation } from './animations.ts';
import type { FontLibrary, FontUse } from './fonts.ts';
import { applyHighlight, wordSpans, type WordSpan } from './highlight.ts';
import { fontUses, layoutText, roughWidth, type TextLayout } from './layout.ts';
import { paintText, restState, textPadding, type BlockState, type Canvas2D, type GlyphState, type Surface } from './paint.ts';
import { Lru } from '../cache.ts';

interface TextScene {
  key: string; uses: FontUse[]; ready: boolean; version: number;
  width: number; height: number;
  layout: TextLayout | null; template: BuiltTemplate | null;
  spans: { key: string; list: WordSpan[] } | null;
}
export interface TextFrame { width: number; height: number; /** 内容框外的留白 */ padX: number; padY: number; /** 相同即画面相同 */ state: string; still: boolean; paint(g: Canvas2D, surface: Surface): void }

/** 文字片段：排版结果按内容缓存，每帧只计算动画状态 */
export class TextRenderer {
  private readonly scenes = new Lru<TextScene>(200);
  readonly fonts: FontLibrary;
  constructor(fonts: FontLibrary) { this.fonts = fonts; }

  scene(draft: Draft, clip: TextClip): TextScene {
    const { width, height } = draft.canvas, key = `${width}x${height}|${JSON.stringify(clip.text)}|${this.fonts.identity(fontUses(clip.text), draft)}`;
    const known = this.scenes.get(key);
    if (known) {
      if (known.version === this.fonts.version && (known.ready || !this.fonts.ready(known.uses, draft))) return known;
      this.scenes.delete(key); // 字体刚就绪，用真实字宽重排
    }
    const def = clip.text.template && templates[clip.text.template.resourceId];
    const names = this.fonts.of(draft), size = { width, height };
    // 先弄清用到哪些字体，全部载入之后才真正量字、排版
    const uses = known?.uses ?? (def ? buildTemplate(def, clip.text, size, names, true).uses : fontUses(clip.text)), ready = this.fonts.ready(uses, draft);
    const template = def ? buildTemplate(def, clip.text, size, names, !ready) : null;
    const layout = template ? null : layoutText(clip.text, size, names, ready ? undefined : roughWidth);
    const scene: TextScene = {
      key, uses, ready, version: this.fonts.version, template, layout, spans: null,
      width: template?.width ?? layout!.width, height: template?.height ?? layout!.height,
    };
    this.scenes.set(key, scene);
    return scene;
  }
  async prepare(draft: Draft, clip: TextClip): Promise<void> { await this.fonts.load(this.scene(draft, clip).uses, draft); }
  measure(draft: Draft, clip: TextClip): Size { const { width, height } = this.scene(draft, clip); return { width, height }; }

  frame(draft: Draft, layer: SceneLayer<TextClip>): TextFrame | null {
    const { clip, localMs, animations } = layer, scene = this.scene(draft, clip);
    if (!scene.ready) { void this.fonts.load(scene.uses, draft); return null; }
    const { template, layout } = scene;
    if (template) {
      const whole = restState(), block: BlockState = { backgroundAlpha: 1, whole };
      // 模板自带进出场；另加的动画把整个模板当作一个字
      const unit: TextLayout = { width: template.width, height: template.height, glyphs: [], lines: [], words: 1, size: template.height, style: clip.text.style, vertical: false, outset: 0 };
      unit.glyphs.push({ ch: '', start: 0, index: 0, line: 0, word: 0, x: 0, y: 0, flatX: 0, flatY: 0, advance: template.width, rotation: 0, turn: 0, shiftX: 0, shiftY: 0, style: null as never });
      const states = [restState()];
      for (const a of animations) applyAnimation(a, unit, states, block);
      const s = states[0]!, exit = template.exit(localMs, clip.durationMs), alpha = whole.alpha * s.alpha * (1 - exit ** 1.6), shrink = 1 - 0.05 * exit ** 2;
      const reach = animationReach(animations.map((a) => a.ref.resourceId), template.height, template.width, template.height), pad = template.padding(localMs, clip.durationMs);
      return {
        ...scene, padX: pad.x + Math.min(reach.x, draft.canvas.width), padY: pad.y + Math.min(reach.y, draft.canvas.width), state: `${scene.key}|${localMs}|${clip.durationMs}|${animations.map((a) => `${a.ref.resourceId}${a.progress}`).join()}`, still: false,
        paint(g, surface) {
          if (alpha <= 0) return;
          if (!animations.length && exit === 0) { template.draw(g, surface, localMs, clip.durationMs); return; }
          const buffer = new OffscreenCanvas(surface.width, surface.height);
          template.draw(buffer.getContext('2d')!, surface, localMs, clip.durationMs);
          const u = template.height * surface.resolution;
          g.save(); g.globalAlpha = alpha; g.translate(surface.originX + (whole.x + s.x) * u, surface.originY + (whole.y + s.y) * u); g.rotate(((whole.rotate + s.rotate) * Math.PI) / 180);
          g.scale(whole.scaleX * s.scaleX * shrink, whole.scaleY * s.scaleY * shrink); if (whole.blur + s.blur > 0.001) g.filter = `blur(${((whole.blur + s.blur) * u * 0.3).toFixed(1)}px)`;
          const wipe = block.wipe;
          if (wipe) { const w = template.width * surface.resolution + pad.x, r = wipe.ratio; g.beginPath(); if (wipe.from === 'center') g.rect((-w / 2) * r, -9e3, w * r, 18e3); else if (wipe.from === 'right') g.rect(w / 2 - w * r, -9e3, w * r, 18e3); else g.rect(-w / 2, -9e3, w * r, 18e3); g.clip(); }
          g.drawImage(buffer, -surface.originX, -surface.originY); g.restore();
        },
      };
    }
    const l = layout!, highlight = clip.caption?.highlight ? clip.caption : null, moving = animations.length > 0;
    // 字号、间距等带关键帧时每帧都不同，用轮换位图，不逐帧占缓存
    const changing = Object.keys(clip.keyframes).some((path) => path.startsWith('text.'));
    let states: GlyphState[] | null = null, state = 'rest';
    const block: BlockState = { backgroundAlpha: 1, whole: restState() };
    if (moving || highlight) states = l.glyphs.map(restState);
    if (highlight) {
      const spanKey = JSON.stringify(highlight.words) + clip.durationMs;
      if (scene.spans?.key !== spanKey) scene.spans = { key: spanKey, list: wordSpans(clip.text.content, highlight, clip.durationMs, l) };
      state = `${JSON.stringify(highlight.highlight)}${applyHighlight(highlight, scene.spans.list, localMs, l, states!, block)}`;
    }
    for (const a of animations) applyAnimation(a, l, states!, block);
    if (moving) state += animations.map((a) => `|${a.ref.resourceId}|${a.progress}|${a.elapsedMs}|${JSON.stringify(a.ref.params)}`).join('');
    const reach = animationReach(animations.map((a) => a.ref.resourceId), l.size, l.width, l.height), pad = textPadding(l) + (highlight && !moving ? l.size * 0.4 : 0), most = draft.canvas.width;
    return { ...scene, padX: pad + Math.min(reach.x, most), padY: pad + Math.min(reach.y, most), state: `${scene.key}|${state}`, still: !moving && !changing, paint: (g, surface) => paintText(g, surface, l, states, block) };
  }
}
