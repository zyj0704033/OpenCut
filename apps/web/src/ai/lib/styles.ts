/** 成片风格：一组彼此协调的资源，一键成片和自动包装共用 */
export interface FilmStyle {
  id: string; name: string; description: string;
  music: string; filter: [id: string, intensity: number];
  /** 标题模板与各处文字；{title} {date} 会被替换，其余为固定文字 */
  title: { template: string; slots: string[] };
  /** 依次轮换使用的转场；空则硬切 */
  transitions: string[]; transitionMs: number;
  /** 一段音乐里各镜头占几拍，循环使用 */
  rhythm: number[];
  caption: string; ending: { template: string; slots: string[] };
  /** 标题出现时的音效 */
  sting: string;
}
export const STYLES: FilmStyle[] = [
  { id: 'fresh', name: '清新日常', description: '明亮轻快，适合 vlog、美食、亲子', music: 'music_sunny_ukulele', filter: ['filter_peach', 0.45], title: { template: 'template_clean', slots: ['{title}', '{date}'] }, transitions: ['transition_dissolve', 'transition_push'], transitionMs: 500, rhythm: [4, 4, 2, 2, 4], caption: 'style_clean', ending: { template: 'template_credits', slots: ['THE END', '感谢观看'] }, sting: 'sfx_pop' },
  { id: 'energetic', name: '活力卡点', description: '节奏快、冲击强，适合运动、街拍、产品', music: 'music_edm_drop', filter: ['filter_vivid', 0.6], title: { template: 'template_impact', slots: ['{title}'] }, transitions: ['transition_zoom_in', 'transition_whip', 'transition_flash'], transitionMs: 260, rhythm: [4, 2, 2, 2, 2, 1, 1, 1, 1, 4], caption: 'style_talk_yellow', ending: { template: 'template_like_bar', slots: ['点赞', '收藏', '关注'] }, sting: 'sfx_impact' },
  { id: 'travel', name: '旅行胶片', description: '温暖自由，适合风景、公路、周末出行', music: 'music_acoustic_travel', filter: ['filter_gold_200', 0.6], title: { template: 'template_frame', slots: ['{title}', '{date}'] }, transitions: ['transition_light_leak', 'transition_dissolve'], transitionMs: 700, rhythm: [4, 4, 2, 2], caption: 'style_soft_shadow', ending: { template: 'template_credits', slots: ['THE END', '下次见'] }, sting: 'sfx_shutter' },
  { id: 'cinematic', name: '电影质感', description: '沉稳大气，适合人物、纪实、预告', music: 'music_cinematic_rise', filter: ['filter_teal_orange', 0.6], title: { template: 'template_documentary', slots: ['{title}', '{date}'] }, transitions: ['transition_fade_black', 'transition_dissolve'], transitionMs: 800, rhythm: [4, 4, 4, 2, 2], caption: 'style_movie', ending: { template: 'template_credits', slots: ['THE END', '感谢观看'] }, sting: 'sfx_cinematic_boom' },
  { id: 'business', name: '简洁商务', description: '干净专业，适合讲解、发布、企业介绍', music: 'music_corporate_bright', filter: ['filter_clear', 0.5], title: { template: 'template_split', slots: ['{title}', '{date}'] }, transitions: ['transition_dissolve'], transitionMs: 400, rhythm: [4, 4, 2, 2], caption: 'style_talk_white', ending: { template: 'template_credits', slots: ['THANKS', '感谢观看'] }, sting: 'sfx_whoosh_soft' },
  { id: 'calm', name: '治愈慢生活', description: '安静松弛，适合雨天、读书、日落', music: 'music_lofi_rain', filter: ['filter_portra', 0.6], title: { template: 'template_vlog_script', slots: ['{title}', '{date}'] }, transitions: ['transition_dissolve', 'transition_luma_fade'], transitionMs: 900, rhythm: [4, 4], caption: 'style_soft_shadow', ending: { template: 'template_credits', slots: ['晚安', '明天见'] }, sting: 'sfx_whoosh_soft' },
];
export const STYLE_IDS = STYLES.map((s) => s.id) as [string, ...string[]];
export const styleOf = (id: string): FilmStyle => STYLES.find((s) => s.id === id) ?? STYLES[0]!;
/** 供测试：引用的资源都要存在 */
export const styleResources = (s: FilmStyle): string[] => [s.music, s.filter[0], s.title.template, ...s.transitions, s.caption, s.ending.template, s.sting];
export const fillSlots = (slots: readonly string[], values: { title: string; date: string }): string[] => slots.map((t) => t.replace('{title}', values.title).replace('{date}', values.date));
