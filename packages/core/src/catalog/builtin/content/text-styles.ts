import type { TextStylePatch } from '../../../schema/index.ts';
import type { TextStyleResource } from '../../types.ts';

type Stroke = NonNullable<TextStylePatch['strokes']>[number];
const st = (color: string, width: number, opacity = 1): Stroke => ({ color, width, opacity });
const soft = (color = '#000000', opacity = 0.55, blur = 0.22, distance = 0.06, angle = 60) => ({ color, opacity, blur, distance, angle });
/** 无模糊的阴影渲染为立体厚度 */
const solid = (color: string, distance: number, angle = 60) => ({ color, opacity: 1, blur: 0, distance, angle });
const glow = (color: string, radius = 0.5, intensity = 0.85) => ({ color, radius, intensity });
const grad = (angle: number, ...colors: string[]) => ({ angle, stops: colors.map((color, i) => ({ offset: Math.round((i / (colors.length - 1)) * 1000) / 1000, color })) });
/** 上下硬分界的双色填充 */
const cut = (top: string, bottom: string, at = 0.5) => ({ angle: 90, stops: [{ offset: 0, color: top }, { offset: at, color: top }, { offset: Math.min(1, at + 0.01), color: bottom }, { offset: 1, color: bottom }] });
const box = (color: string, o: Partial<NonNullable<TextStylePatch['background']>> = {}) => ({ color, opacity: 1, radius: 0.15, paddingX: 0.35, paddingY: 0.12, offsetX: 0, offsetY: 0, shape: 'block' as const, ...o });

const style = (category: string) => (id: string, name: string, description: string, tags: string, patch: TextStylePatch): TextStyleResource => ({
  id: `style_${id}`, kind: 'textStyle', name, category, description, tags: tags.split(' '),
  // 每个花字都写全装饰属性，换花字时不残留上一个的效果
  style: { color: '#ffffff', gradient: null, bold: true, italic: false, strokes: [], shadow: null, glow: null, background: null, letterSpacing: 0, ...patch },
});
const base = style('基础'), show = style('综艺'), neon = style('发光'), metal = style('质感'), fresh = style('清新'), retro = style('复古'), cn = style('国风'), sub = style('字幕');

/** 花字预设。结构即 TextStylePatch，套用后每一项仍可单独调整。 */
export const textStyleResources: TextStyleResource[] = [
  base('white_outline', '白字黑边', '白色填充配黑色描边，任何画面上都清晰', '通用 清晰 描边', { strokes: [st('#000000', 0.09)] }),
  base('yellow_outline', '黄字黑边', '黄色填充配粗黑描边，醒目易读', '综艺 醒目 描边', { color: '#ffd400', strokes: [st('#000000', 0.12)] }),
  base('black_outline', '黑字白边', '黑色填充配粗白描边，适合明亮画面', '清晰 描边 明亮', { color: '#141414', strokes: [st('#ffffff', 0.11)] }),
  base('red_outline', '红字白边', '正红填充白描边，强调警示', '强调 警示 描边', { color: '#f01f32', strokes: [st('#ffffff', 0.1)], shadow: soft('#000000', 0.45) }),
  base('soft_shadow', '柔和投影', '白字加柔和阴影，自然不抢眼', '简约 阴影 自然', { shadow: soft('#000000', 0.92, 0.24, 0.06) }),
  base('hollow', '空心字', '只有白色轮廓，中间透明', '镂空 海报 潮流', { color: '#ffffff00', strokes: [st('#ffffff', 0.032)], shadow: soft('#000000', 0.45, 0.16, 0.03, 90) }),
  base('double_stroke', '双层描边', '白字蓝内边白外边，活泼干净', '描边 活泼 蓝色', { strokes: [st('#2f6bff', 0.08), st('#ffffff', 0.05)], shadow: soft('#0b1f5c', 0.4) }),

  show('gold_pop', '综艺金黄', '金黄渐变配棕红和白色双描边，综艺大字标配', '综艺 金色 搞笑 大字', { gradient: grad(90, '#fffbd0', '#ffe100', '#ff8a00'), strokes: [st('#7a1d00', 0.06), st('#ffffff', 0.05)], shadow: solid('#3a0d00', 0.1) }),
  show('candy', '糖果粉', '粉色渐变加白紫描边，可爱俏皮', '可爱 粉色 少女', { gradient: grad(90, '#ffd9ec', '#ff6bb0'), strokes: [st('#ffffff', 0.06), st('#c02c86', 0.045)], shadow: soft('#7a0f52', 0.4) }),
  show('fresh_green', '活力绿', '亮绿渐变配深绿粗边与立体厚度', '活力 绿色 健康', { gradient: grad(90, '#f1ffb0', '#8fe83a', '#2fb84c'), strokes: [st('#0d4a26', 0.075)], shadow: solid('#062b15', 0.09) }),
  show('blue_burst', '冰爽蓝', '冰蓝渐变配深蓝描边与白外边', '清凉 蓝色 夏天', { gradient: grad(90, '#ffffff', '#8fe4ff', '#1f9bff'), strokes: [st('#0b3b9e', 0.065), st('#ffffff', 0.04)], shadow: solid('#072659', 0.08) }),
  show('fire', '烈焰', '黄橙红渐变配深红描边，热血燃爆', '火焰 热血 燃 运动', { gradient: grad(90, '#fff7a0', '#ffb300', '#ff3d00'), strokes: [st('#5a0a00', 0.06)], glow: glow('#ff5a00', 0.55, 0.8) }),
  show('purple_punch', '紫电', '白紫渐变配深紫厚边，电竞解说感', '电竞 紫色 游戏', { gradient: grad(90, '#ffffff', '#d9b8ff', '#9b4dff'), strokes: [st('#2a0a66', 0.075), st('#c79bff', 0.02)], shadow: solid('#17043d', 0.09) }),
  show('two_tone', '双拼色', '上白下黄的硬切双色，醒目有趣', '双色 醒目 综艺', { gradient: cut('#ffffff', '#ffd92e', 0.52), strokes: [st('#1b1b1f', 0.09)], shadow: solid('#ff3b5c', 0.09, 45) }),
  show('comic', '漫画拟声', '黄字红厚度黑边，漫画爆炸感', '漫画 搞笑 冲击', { color: '#ffe81f', italic: true, strokes: [st('#101010', 0.075)], shadow: solid('#e8202f', 0.13, 50) }),
  show('sticker', '贴纸字', '彩色字加厚白边和投影，像剪下的贴纸', '贴纸 可爱 手账', { color: '#ff5a5f', strokes: [st('#ffffff', 0.16)], shadow: soft('#000000', 0.45, 0.16, 0.06, 90) }),
  show('mint_shadow', '薄荷撞色', '奶白字配薄荷绿厚度，年轻清爽', '撞色 清爽 潮流', { color: '#fffdf2', strokes: [st('#12312f', 0.055)], shadow: solid('#2fd6c3', 0.12, 45) }),

  neon('neon_pink', '粉色霓虹', '白芯粉色灯管发光，夜店招牌感', '霓虹 粉色 夜晚 酒吧', { color: '#fff0f8', strokes: [st('#ff4fa3', 0.022)], glow: glow('#ff2f93', 0.7, 0.95), bold: false }),
  neon('neon_blue', '蓝色霓虹', '白芯蓝色灯管发光，科技冷感', '霓虹 蓝色 科技 夜晚', { color: '#ecfbff', strokes: [st('#2fc8ff', 0.022)], glow: glow('#0a9cff', 0.7, 0.95), bold: false }),
  neon('neon_green', '绿色霓虹', '荧光绿发光，黑客与酸性风格', '霓虹 绿色 酸性 黑客', { color: '#f4ffe6', strokes: [st('#7dff3a', 0.022)], glow: glow('#3ee600', 0.7, 0.9), bold: false }),
  neon('neon_outline', '霓虹空心', '只有发光轮廓的空心灯管字', '霓虹 空心 线条', { color: '#ffffff00', strokes: [st('#fff0fd', 0.03)], glow: glow('#d63bff', 0.6, 1), bold: true }),
  neon('warm', '暖光', '奶油色字带柔和暖光晕，温馨治愈', '温暖 治愈 夜灯', { color: '#fff8e6', strokes: [st('#ff9f45', 0.026)], glow: glow('#ff8a1f', 0.75, 0.9) }),
  neon('moon', '月光', '冷白字带淡蓝光晕，安静梦幻', '梦幻 安静 夜晚', { color: '#ffffff', strokes: [st('#8fb4ff', 0.024)], glow: glow('#5f92ff', 0.8, 0.95), bold: false, letterSpacing: 0.06 }),
  neon('cyber', '赛博朋克', '黄字青色光晕与品红厚度', '赛博朋克 科幻 游戏', { color: '#fcee0a', shadow: solid('#ff0a5e', 0.05, 0), glow: glow('#00e5ff', 0.55, 0.75) }),

  metal('gold', '鎏金', '明暗交替的金属金色，隆重高级', '金色 奢华 颁奖 高级', { gradient: grad(90, '#fffbe0', '#ffd75e', '#b8741a', '#fff0b0', '#d99a2b'), strokes: [st('#4a2200', 0.045), st('#ffe7a3', 0.018)], shadow: solid('#2a1200', 0.075, 90) }),
  metal('silver', '铂银', '冷调银色金属渐变，科技高级', '银色 金属 科技 高级', { gradient: grad(90, '#ffffff', '#dbe2ec', '#8793a6', '#ffffff', '#b4bfce'), strokes: [st('#1a2130', 0.05), st('#dfe6f0', 0.02)], shadow: solid('#0b0f17', 0.075, 90) }),
  metal('rose_gold', '玫瑰金', '粉金渐变，精致优雅', '玫瑰金 优雅 美妆 婚礼', { gradient: grad(90, '#fff6f1', '#ffc7b3', '#c46a5a', '#ffe9df', '#e39c89'), strokes: [st('#5c211b', 0.04), st('#fff1ea', 0.022)], shadow: soft('#3a120c', 0.65, 0.2, 0.06, 90) }),
  metal('chrome', '镀铬', '蓝天与地平线倒影的镀铬效果', '金属 八十年代 汽车', { gradient: { angle: 90, stops: [{ offset: 0.05, color: '#2b6fd6' }, { offset: 0.45, color: '#e9f6ff' }, { offset: 0.52, color: '#3a2a1c' }, { offset: 0.75, color: '#c99a5a' }, { offset: 1, color: '#fff6df' }] }, strokes: [st('#ffffff', 0.025), st('#15233f', 0.035)] }),
  metal('ice', '冰晶', '冰蓝半透质感带白边与冷光', '冰 冬天 清冷', { gradient: grad(90, '#ffffff', '#a5e2ff', '#3d9ee8'), strokes: [st('#ffffff', 0.03), st('#1668b0', 0.045)], glow: glow('#4fc3ff', 0.5, 0.7) }),
  metal('block', '立体方块', '白字配长厚度，建筑感强', '立体 3D 大标题', { color: '#ffffff', shadow: solid('#2f55ff', 0.2, 45) }),
  metal('aurora', '极光渐变', '青紫粉横向渐变，现代时髦', '渐变 时尚 科技 发布会', { gradient: grad(0, '#0fd3b2', '#2f86ff', '#8b46ff', '#ff45b2'), strokes: [st('#ffffff', 0.07)], shadow: solid('#2a1f66', 0.09, 60) }),
  metal('sunset', '落日渐变', '橙粉紫横向渐变，黄昏氛围', '渐变 夕阳 旅行 浪漫', { gradient: grad(0, '#ffb52b', '#ff6a3a', '#ee2f7b', '#7b3fd8'), strokes: [st('#fff4e2', 0.07)], shadow: solid('#5b1746', 0.09, 60) }),

  fresh('milk', '奶油', '奶白字配浅棕描边，柔和温润', '奶油 温柔 日常 vlog', { color: '#fffaf0', strokes: [st('#9a6a45', 0.055)], shadow: solid('#d8ab7c', 0.085, 70) }),
  fresh('peach', '蜜桃', '蜜桃粉字配白边和浅影', '粉色 甜美 少女', { gradient: grad(90, '#ffc3a6', '#ff6f8f'), strokes: [st('#fffaf6', 0.07), st('#ff8c9d', 0.035)], shadow: soft('#b2455a', 0.4, 0.14, 0.05, 90) }),
  fresh('matcha', '抹茶', '抹茶绿字配米白边', '绿色 自然 清新 美食', { color: '#5f8f4e', strokes: [st('#fdfbea', 0.09)], shadow: soft('#31482a', 0.3, 0.12, 0.05, 90) }),
  fresh('sky', '晴空', '天蓝到白的渐变配浅边', '蓝色 清新 旅行', { gradient: grad(90, '#3d9bff', '#9ad6ff'), strokes: [st('#ffffff', 0.08)], shadow: soft('#1c4b80', 0.3, 0.14, 0.05, 90) }),
  fresh('journal', '手账标签', '深棕字配米色底块，手账感', '手账 标签 日记', { color: '#5a4030', bold: false, background: box('#fff3d6', { radius: 0.08 }) }),
  fresh('marker', '马克笔底', '黑字压在荧光黄色块上', '荧光笔 重点 学习', { color: '#161616', background: box('#ffe838', { radius: 0.04, paddingX: 0.16, paddingY: 0.02, shape: 'line' }) }),

  retro('arcade', '街机', '黄红渐变配深蓝边与青色厚度', '游戏 街机 像素 80年代', { gradient: cut('#fff46b', '#ff9b1f', 0.5), strokes: [st('#1a1466', 0.07)], shadow: solid('#18c8ff', 0.1, 90) }),
  retro('vintage', '老海报', '米色字配砖红厚度，复古印刷感', '复古 海报 印刷', { color: '#fdf0d0', strokes: [st('#7a2a1c', 0.045)], shadow: solid('#c9502f', 0.11, 45) }),
  retro('vhs', '录像带', '白字带红青错位，故障录像感', '故障 录像带 VHS', { color: '#ffffff', strokes: [st('#ff2a4d', 0.024, 0.9)], shadow: { color: '#00e0ff', opacity: 0.95, blur: 0.01, distance: 0.075, angle: 180 } }),
  retro('synthwave', '合成波', '粉紫蓝渐变配白边与紫光', '蒸汽波 80年代 复古 夜晚', { gradient: grad(90, '#5cf0ff', '#a06bff', '#ff4fb8'), strokes: [st('#ffffff', 0.02), st('#2a0a5e', 0.05)], glow: glow('#b43dff', 0.5, 0.75) }),
  retro('newspaper', '报纸剪字', '黑字白底块，逐行贴出', '报纸 剪报 悬疑', { color: '#101010', background: box('#f7f4ea', { radius: 0, shape: 'line', paddingX: 0.22, paddingY: 0.03 }), shadow: null }),

  cn('vermilion', '朱砂', '朱红字配米白边，国风印章色', '国风 红色 传统', { color: '#c8261d', strokes: [st('#fdf4e2', 0.08)], shadow: soft('#3d0a06', 0.4) }),
  cn('ink', '水墨', '墨黑字带晕染，意境悠远', '国风 水墨 古风 诗词', { color: '#15161a', bold: false, strokes: [st('#ffffff', 0.05, 0.55)], glow: glow('#ffffff', 0.85, 1) }),
  cn('festive', '喜庆金红', '金色渐变配大红粗边，春节专用', '春节 新年 喜庆 节日', { gradient: grad(90, '#fffbe0', '#ffdc6b', '#f0a01f'), strokes: [st('#c1121b', 0.1), st('#ffd98a', 0.022)], shadow: soft('#4a0004', 0.55) }),
  cn('jade', '青玉', '青绿渐变带浅边，温润如玉', '国风 青绿 古风', { gradient: grad(90, '#f6fff9', '#a6ebca', '#37987c', '#dcf9ea'), strokes: [st('#0c3a30', 0.05), st('#e8d49a', 0.022)], shadow: soft('#04201a', 0.6, 0.2, 0.06, 90) }),
  cn('gold_ink', '描金', '深底金边的烫金质感', '国风 烫金 庄重', { color: '#2a160c', strokes: [st('#f3cf7a', 0.05), st('#2a160c', 0.045)], shadow: soft('#000000', 0.6, 0.2, 0.05, 90) }),

  sub('clean', '标准字幕', '白字细黑边，对白字幕首选', '字幕 对白 通用', { bold: false, strokes: [st('#000000', 0.06)], shadow: soft('#000000', 0.4, 0.12, 0.03, 90) }),
  sub('box', '黑底字幕', '白字配半透明黑底，任何画面都清楚', '字幕 底框 清楚', { bold: false, background: box('#000000', { opacity: 0.62, radius: 0.14 }) }),
  sub('white_box', '白底字幕', '黑字配白色圆角底，访谈感', '字幕 底框 访谈', { color: '#15171c', background: box('#ffffff', { opacity: 0.94, radius: 0.24 }) }),
  sub('line_box', '逐行黑底', '每行单独贴合的黑色底条', '字幕 底条 纪录片', { background: box('#000000', { opacity: 0.85, shape: 'line', radius: 0.04, paddingX: 0.24, paddingY: 0.02 }) }),
  sub('movie', '电影字幕', '淡黄字细阴影，院线感', '字幕 电影 淡黄', { color: '#fff3c4', bold: false, shadow: soft('#000000', 0.9, 0.1, 0.045, 45) }),
  sub('talk_yellow', '口播黄字', '亮黄粗字黑边，短视频口播常用', '字幕 口播 短视频 醒目', { color: '#ffe32e', strokes: [st('#000000', 0.11)], shadow: solid('#000000', 0.05, 90) }),
  sub('talk_white', '口播粗白', '粗白字厚黑边，手机上也看得清', '字幕 口播 短视频', { strokes: [st('#000000', 0.13)], shadow: solid('#000000', 0.05, 90) }),
  sub('accent_box', '彩底字幕', '白字配品牌蓝色圆角底', '字幕 底框 商务', { background: box('#2563ff', { radius: 0.2 }) }),
];
