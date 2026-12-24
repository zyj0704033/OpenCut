import type { Resource } from '../../types.ts';
import { musicResources, sfxResources } from './audio.ts';
import { fontResources } from './fonts.ts';
import { projectTemplateResources } from './project-templates.ts';
import { stickerResources } from './stickers.ts';
import { textAnimationResources } from './text-animations.ts';
import { textStyleResources } from './text-styles.ts';
import { textTemplateResources } from './text-templates.ts';

/** 内容类资源元数据：字体、花字、文字模板、文字动画、贴纸、音乐、音效、成片模板（E 区拥有本文件夹）。 */
export const contentResources: Resource[] = [
  ...textStyleResources, ...textTemplateResources, ...textAnimationResources, ...fontResources, ...stickerResources, ...musicResources, ...sfxResources, ...projectTemplateResources,
];
