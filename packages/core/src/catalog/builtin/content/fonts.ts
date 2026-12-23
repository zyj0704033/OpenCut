import type { FontResource } from '../../types.ts';

/** 所有字体都以思源黑体兜底，缺字时仍能一致显示 */
const FALLBACK = '"OC Noto Sans SC","Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const font = (id: string, name: string, category: string, family: string, description: string, tags: string[], license = 'OFL-1.1'): FontResource =>
  ({ id: `font_${id}`, kind: 'font', name, category, description, tags, family: family === 'Noto Sans SC' ? FALLBACK : `"OC ${family}",${FALLBACK}`, license });

const CN = '中文', DISPLAY = '英文标题', SCRIPT = '英文手写', TECH = '英文风格';

/** 字体文件在 apps/web/public/content/fonts，按需分片加载；许可证随字体保存。 */
export const fontResources: FontResource[] = [
  font('sans', '思源黑体', CN, 'Noto Sans SC', '中性无衬线黑体，默认字体，适合正文与字幕', ['黑体', '默认', '正文', '字幕', '现代']),
  font('sans_black', '思源黑体 特粗', CN, 'Noto Sans SC', '极粗黑体，冲击力强，适合大标题和综艺字', ['黑体', '粗体', '标题', '醒目', '综艺']),
  font('serif', '思源宋体', CN, 'Noto Serif SC', '端正宋体，文艺、正式，适合引文与旁白', ['宋体', '文艺', '正式', '电影感']),
  font('serif_black', '思源宋体 特粗', CN, 'Noto Serif SC', '粗宋体标题，庄重大气，适合纪录片片名', ['宋体', '粗体', '标题', '大气', '纪录片']),
  font('smiley', '得意黑', CN, 'Smiley Sans', '窄身斜体黑体，时髦有速度感，适合潮流标题', ['黑体', '斜体', '潮流', '运动', '标题']),
  font('kuaile', '站酷快乐体', CN, 'ZCOOL KuaiLe', '圆润俏皮的卡通字体，适合美食、萌宠和亲子', ['可爱', '卡通', '圆体', '搞笑']),
  font('huangyou', '站酷庆科黄油体', CN, 'ZCOOL Huangyou', '粗厚紧凑的方圆标题字，适合综艺和促销', ['标题', '综艺', '促销', '粗体']),
  font('xiaowei', '站酷小薇体', CN, 'ZCOOL XiaoWei', '清秀复古的刻本风格，适合文艺与国风', ['文艺', '复古', '国风', '清新']),
  font('mashan', '马善政毛笔楷书', CN, 'Ma Shan Zheng', '饱满有力的毛笔楷书，适合国风与节庆', ['毛笔', '书法', '国风', '春节']),
  font('zhimang', '志莽行书', CN, 'Zhi Mang Xing', '洒脱连贯的行书，适合武侠和古诗', ['行书', '书法', '国风', '武侠']),
  font('longcang', '龙藏体', CN, 'Long Cang', '随性的钢笔行楷，适合日记和手写感文案', ['手写', '行楷', '日记', '治愈']),
  font('maocao', '流江毛草', CN, 'Liu Jian Mao Cao', '狂放草书，笔势强，适合大字片名', ['草书', '书法', '狂放', '国风']),
  font('lubrifont', '滑油字', CN, 'WDXL Lubrifont', '窄长的美术黑体，复古海报感', ['复古', '海报', '窄体', '标题']),
  font('wenkai', '霞鹜文楷', CN, 'LXGW WenKai', '温润的楷体，易读，适合长段落与文艺字幕', ['楷体', '文艺', '正文', '治愈']),
  font('pixel', '缝合像素', CN, 'Fusion Pixel', '12 像素点阵字，中英文齐全，适合游戏与复古', ['像素', '游戏', '复古', '8bit']),

  font('bebas', 'Bebas Neue', DISPLAY, 'Bebas Neue', '高挑全大写窄体，海报与片头常用', ['海报', '窄体', '电影感', 'vlog']),
  font('anton', 'Anton', DISPLAY, 'Anton', '厚重窄体，适合强冲击标题', ['粗体', '海报', '运动']),
  font('oswald', 'Oswald', DISPLAY, 'Oswald', '清晰的窄体无衬线，适合信息条', ['窄体', '新闻', '信息']),
  font('montserrat', 'Montserrat', DISPLAY, 'Montserrat', '几何无衬线，现代干净，品牌感强', ['现代', '几何', '商务']),
  font('archivo', 'Archivo Black', DISPLAY, 'Archivo Black', '宽厚的黑体，适合大数字和口号', ['粗体', '现代', '数字']),
  font('playfair', 'Playfair Display', DISPLAY, 'Playfair Display', '高对比衬线，优雅时尚，杂志标题感', ['衬线', '杂志', '优雅', '婚礼']),
  font('abril', 'Abril Fatface', DISPLAY, 'Abril Fatface', '粗衬线展示体，华丽复古', ['衬线', '复古', '华丽']),
  font('cinzel', 'Cinzel', DISPLAY, 'Cinzel', '罗马碑刻风大写，史诗与奇幻感', ['史诗', '电影感', '奇幻']),
  font('alfa', 'Alfa Slab One', DISPLAY, 'Alfa Slab One', '厚重板状衬线，西部与运动风', ['粗体', '复古', '运动']),
  font('righteous', 'Righteous', DISPLAY, 'Righteous', '装饰艺术圆角字，七十年代派对感', ['复古', '派对', '圆角']),
  font('bungee', 'Bungee', DISPLAY, 'Bungee', '街头招牌字，方正醒目', ['街头', '招牌', '潮流']),
  font('luckiest', 'Luckiest Guy', DISPLAY, 'Luckiest Guy', '美式漫画粗体，活泼夸张', ['漫画', '搞笑', '卡通'], 'Apache-2.0'),
  font('bangers', 'Bangers', DISPLAY, 'Bangers', '漫画拟声词风格，带斜度', ['漫画', '动感', '搞笑']),
  font('fredoka', 'Fredoka', DISPLAY, 'Fredoka', '圆润友好的粗圆体，适合亲子与可爱内容', ['圆体', '可爱', '亲子']),
  font('rubik_mono', 'Rubik Mono One', DISPLAY, 'Rubik Mono One', '等宽粗方块字，适合倒数和大数字', ['数字', '等宽', '粗体']),
  font('monoton', 'Monoton', DISPLAY, 'Monoton', '多线条霓虹招牌字，复古派对感', ['霓虹', '复古', '线条']),

  font('lobster', 'Lobster', SCRIPT, 'Lobster', '粗体连写花体，复古餐饮招牌感', ['花体', '复古', '美食']),
  font('pacifico', 'Pacifico', SCRIPT, 'Pacifico', '圆润的海岸手写体，轻松度假感', ['手写', '夏日', '旅行', 'vlog']),
  font('shrikhand', 'Shrikhand', SCRIPT, 'Shrikhand', '粗壮斜体花字，热情复古', ['花体', '复古', '醒目']),
  font('dancing', 'Dancing Script', SCRIPT, 'Dancing Script', '轻盈活泼的连写手写体', ['手写', '浪漫', '婚礼']),
  font('great_vibes', 'Great Vibes', SCRIPT, 'Great Vibes', '优雅的铜版花体，适合婚礼与请柬', ['花体', '优雅', '婚礼']),
  font('caveat', 'Caveat', SCRIPT, 'Caveat', '自然随手写的笔记体', ['手写', '笔记', '日记']),
  font('marker', 'Permanent Marker', SCRIPT, 'Permanent Marker', '马克笔手写大写字，街头随性', ['马克笔', '街头', '手写'], 'Apache-2.0'),

  font('orbitron', 'Orbitron', TECH, 'Orbitron', '几何未来感字体，适合科技与科幻', ['科技', '科幻', '未来']),
  font('audiowide', 'Audiowide', TECH, 'Audiowide', '宽体科技字，电竞与赛车感', ['科技', '电竞', '赛车']),
  font('press_start', 'Press Start 2P', TECH, 'Press Start 2P', '8 位街机像素英文字', ['像素', '游戏', '8bit']),
  font('black_ops', 'Black Ops One', TECH, 'Black Ops One', '军事镂空模板字', ['军事', '硬核', '游戏']),
  font('special_elite', 'Special Elite', TECH, 'Special Elite', '老式打字机字迹，悬疑与档案感', ['打字机', '悬疑', '复古'], 'Apache-2.0'),
  font('space_mono', 'Space Mono', TECH, 'Space Mono', '等宽代码字体，极客感', ['代码', '等宽', '科技']),
  font('creepster', 'Creepster', TECH, 'Creepster', '滴落的恐怖片标题字', ['恐怖', '万圣节']),
];
