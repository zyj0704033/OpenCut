import type { ParamDef, VoiceEffectResource } from '../types.ts';

const intensity = (value = 0.7): ParamDef => ({ key: 'intensity', label: '强度', type: 'number', min: 0, max: 1, step: 0.01, default: value, display: 'percent' });
const voice = (id: string, name: string, description: string, tags: string[], category: string, ...extra: ParamDef[]): VoiceEffectResource =>
  ({ id: `voice_${id}`, kind: 'voiceEffect', name, description, tags, category, params: [intensity(), ...extra] });

/** 变声效果元数据（B 区拥有本文件）。DSP 实现按相同 ID 登记在 apps/web/src/engine/media/audio/effects.ts。 */
export const audioResources: VoiceEffectResource[] = [
  voice('loli', '萝莉', '音调明显升高、低频收薄的稚嫩童声，适合可爱、搞笑配音', ['升调', '可爱', '女声', '童声'], '人声'),
  voice('girl', '女声', '适度升调并提亮中高频，把男声变得接近女声', ['升调', '女声', '反串'], '人声'),
  voice('boy', '男声', '适度降调并加厚中低频，把女声变得接近男声', ['降调', '男声', '反串'], '人声'),
  voice('uncle', '大叔', '低沉浑厚的中年男声，适合旁白、严肃或反差搞笑', ['降调', '低沉', '男声', '旁白'], '人声'),
  voice('chipmunk', '花栗鼠', '音调极高的卡通尖细嗓音，适合动物配音和快节奏搞笑', ['升调', '卡通', '搞笑', '动物'], '搞怪'),
  voice('monster', '怪兽', '音调极低并带失真的怪物嗓音，适合恐怖、反派角色', ['降调', '恐怖', '反派', '失真'], '搞怪'),
  voice('robot', '机器人', '环形调制产生的机械金属嗓音，适合科幻、游戏角色', ['机械', '科幻', '金属'], '搞怪'),
  voice('electronic', '电音', '声码器把人声变成电子合成器般的固定音高，适合潮流、音乐类内容', ['合成器', '声码器', '潮流', '科幻'], '搞怪'),
  voice('whisper', '耳语', '去掉音高、只剩气声的悄悄话，适合悬疑、秘密、内心独白', ['气声', '悬疑', '安静'], '搞怪'),
  voice('tremble', '颤音', '音高快速抖动，表现寒冷、害怕或紧张', ['抖动', '害怕', '搞笑'], '搞怪'),
  voice('telephone', '电话', '只保留中频的听筒声，适合通话、连线场景', ['听筒', '通话', '窄带'], '设备'),
  voice('walkie', '对讲机', '窄频、失真并带底噪的无线电通话声，适合军事、任务场景', ['无线电', '失真', '军事'], '设备'),
  voice('megaphone', '扩音器', '中频突出、略带破音和回响的大喇叭声，适合喊话、促销', ['喇叭', '喊话', '促销'], '设备'),
  voice('radio', '老式收音机', '频段变窄并带轻微噼啪声，适合怀旧、年代感旁白', ['复古', '怀旧', '广播'], '设备'),
  voice('vinyl', '黑胶唱片', '轻微音高漂移、高频变柔并带炒豆声，适合给音乐增加复古感', ['复古', '音乐', '温暖'], '设备'),
  voice('echo', '回声', '清晰重复并逐渐减弱的回声，适合强调结尾的一句话', ['重复', '强调', '空旷'], '空间', { key: 'timeMs', label: '间隔', type: 'number', min: 60, max: 1000, step: 10, default: 320, display: 'ms' }),
  voice('valley', '山谷', '左右交替、绵长的远处回声，适合户外、呼喊', ['回声', '户外', '空旷'], '空间'),
  voice('hall', '大厅', '音乐厅般的宽阔混响，适合演讲、歌唱、庄重氛围', ['混响', '演讲', '歌唱'], '空间', { key: 'size', label: '空间大小', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent' }),
  voice('bathroom', '浴室', '瓷砖房间的短促明亮混响，适合小空间、唱歌搞笑', ['混响', '小空间', '唱歌'], '空间'),
  voice('ktv', 'KTV', '人声提亮并加短回声与混响的麦克风效果，适合翻唱', ['唱歌', '麦克风', '混响'], '空间'),
  voice('underwater', '水下', '沉闷且缓慢晃动，像在水中听到的声音', ['沉闷', '梦境', '潜水'], '空间'),
  voice('chorus', '合唱', '叠加轻微错位的声部，声音更宽更厚，适合歌声与音乐', ['加厚', '宽广', '音乐'], '空间'),
  voice('surround', '环绕立体声', '声音在左右耳之间缓慢移动的 8D 效果，戴耳机最明显', ['8D', '耳机', '沉浸'], '空间', { key: 'speed', label: '环绕速度', type: 'number', min: 0.05, max: 1, step: 0.05, default: 0.15 }),
  voice('bass', '低音增强', '大幅提升低频，鼓点与贝斯更有冲击力，适合动感音乐', ['重低音', '动感', '音乐'], '空间'),
];
