import type { Resource } from '../../types.ts';

const all = '"Noto Sans CJK SC","Noto Sans SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';

/** 内容类资源元数据：字体、花字、文字模板、文字动画、贴纸、音乐、音效（E 区拥有本文件夹）。 */
export const contentResources: Resource[] = [
  { id: 'font_sans', kind: 'font', name: '系统黑体', category: '基础', description: '中性无衬线黑体，默认字体', tags: ['黑体', '默认', '正文'], family: all, license: 'system' },
  { id: 'style_yellow_outline', kind: 'textStyle', name: '黄字黑边', category: '基础', description: '黄色填充配粗黑描边，醒目易读', tags: ['综艺', '醒目', '描边'],
    style: { color: '#ffd400', bold: true, gradient: null, strokes: [{ color: '#000000', width: 0.12, opacity: 1 }], shadow: null, glow: null, background: null } },
  { id: 'text_anim_fade_in', kind: 'animation', slot: 'in', target: 'text', name: '渐显', category: '入场', description: '整体由透明渐变为可见', tags: ['淡入'], defaultDurationMs: 500 },
  { id: 'text_anim_typewriter', kind: 'animation', slot: 'in', target: 'text', name: '打字机', category: '入场', description: '文字逐个出现', tags: ['逐字', '打字'], defaultDurationMs: 1000 },
  { id: 'text_anim_fade_out', kind: 'animation', slot: 'out', target: 'text', name: '渐隐', category: '出场', description: '整体由可见渐变为透明', tags: ['淡出'], defaultDurationMs: 500 },
  { id: 'sticker_star', kind: 'sticker', name: '闪亮星星', category: '表情', description: '金黄色五角星', tags: ['星星', '闪亮'], aspect: 1, baseSize: 0.3, animated: false },
];
