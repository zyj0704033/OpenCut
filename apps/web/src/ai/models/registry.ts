/** 各模型的下载清单。全部许可宽松；首次使用时下载并缓存在本机 */
export interface ModelInfo { id: string; name: string; use: string; license: string; repo: string; /** 仓库内文件；尺寸为字节，用于显示进度 */ files: Record<string, number>; /** 需要显卡加速才够快 */ gpu?: boolean }

const whisper = (size: string, name: string, use: string, encoder: [string, number], decoder: [string, number], gpu = false): ModelInfo => ({
  id: `whisper-${size}`, name, use, license: 'MIT', repo: `onnx-community/whisper-${size}_timestamped`, ...(gpu ? { gpu } : {}),
  files: { [`onnx/encoder_model_${encoder[0]}.onnx`]: encoder[1], [`onnx/decoder_model_merged_${decoder[0]}.onnx`]: decoder[1], 'tokenizer.json': 2_480_000 },
});
export const MODELS = {
  'whisper-base': whisper('base', '语音识别·快速', '速度快，适合口齿清晰的录音', ['quantized', 23_159_167], ['quantized', 53_712_708]),
  'whisper-small': whisper('small', '语音识别·均衡', '中英文准确率明显更好，推荐', ['quantized', 92_240_498], ['quantized', 156_795_750]),
  'whisper-large-v3-turbo': whisper('large-v3-turbo', '语音识别·高精度', '最准，需要显卡加速', ['q4f16', 370_035_000], ['q4f16', 193_566_000], true),
  vad: { id: 'vad', name: '人声检测', use: '找出说话的片段', license: 'MIT', repo: 'onnx-community/silero-vad', files: { 'onnx/model.onnx': 2_243_022 } },
  person: { id: 'person', name: '人像抠图', use: '智能抠像（人像）、智能转比例', license: 'Apache-2.0', repo: 'Xenova/modnet', files: { 'onnx/model.onnx': 25_888_640 } },
  foreground: { id: 'foreground', name: '主体识别', use: '智能抠像（主体）', license: 'Apache-2.0', repo: 'BritishWerewolf/U-2-Netp', files: { 'onnx/model.onnx': 4_574_861 } },
  voice: { id: 'voice', name: '文本朗读', use: '中英文语音合成', license: 'Apache-2.0', repo: 'onnx-community/Kokoro-82M-v1.1-zh-ONNX', files: { 'onnx/model_quantized.onnx': 127_356_597, 'tokenizer.json': 5_000 } },
  lexicon: { id: 'lexicon', name: '发音词典', use: '文本朗读用', license: 'Apache-2.0', repo: 'csukuangfj/kokoro-multi-lang-v1_1', files: { 'lexicon-zh.txt': 2_120_131, 'lexicon-us-en.txt': 5_956_885 } },
} as const satisfies Record<string, ModelInfo>;
export type ModelId = keyof typeof MODELS;
export const modelSize = (m: ModelInfo): number => Object.values(m.files).reduce((a, b) => a + b, 0);

export interface AsrModel { id: 'whisper-base' | 'whisper-small' | 'whisper-large-v3-turbo'; label: string }
export const ASR_MODELS: AsrModel[] = [{ id: 'whisper-small', label: '均衡（推荐）' }, { id: 'whisper-base', label: '快速' }, { id: 'whisper-large-v3-turbo', label: '高精度（需显卡）' }];

export interface Voice { id: string; name: string; gender: 'female' | 'male'; language: 'zh' | 'en' }
/** 音色取自 Kokoro v1.1-zh，名称为本产品自拟 */
export const VOICES: Voice[] = [
  { id: 'zf_001', name: '知夏·亲和女声', gender: 'female', language: 'zh' }, { id: 'zf_008', name: '晴岚·清亮女声', gender: 'female', language: 'zh' },
  { id: 'zf_032', name: '若溪·温柔女声', gender: 'female', language: 'zh' }, { id: 'zf_059', name: '云舒·沉稳女声', gender: 'female', language: 'zh' },
  { id: 'zm_010', name: '景行·播音男声', gender: 'male', language: 'zh' }, { id: 'zm_020', name: '牧野·磁性男声', gender: 'male', language: 'zh' },
  { id: 'zm_045', name: '子衿·青年男声', gender: 'male', language: 'zh' }, { id: 'zm_080', name: '长风·浑厚男声', gender: 'male', language: 'zh' },
  { id: 'af_maple', name: 'Maple·English', gender: 'female', language: 'en' }, { id: 'af_sol', name: 'Sol·English', gender: 'female', language: 'en' }, { id: 'bf_vale', name: 'Vale·British', gender: 'female', language: 'en' },
];
