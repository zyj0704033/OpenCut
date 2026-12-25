import type { Tool } from '@modelcontextprotocol/sdk/types.js';

const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] => ({ type: 'object', properties, required });
const read = { readOnlyHint: true, openWorldHint: false }, write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const ms = (description: string) => ({ type: 'integer', minimum: 0, description });

/** 只能在打开着的网页里做的事：看画面、智能工具、导入导出 */
export const LIVE_TOOLS: Tool[] = [
  { name: 'get_editor_state', description: '用户此刻在网页里看着什么：草稿时间线、选中的片段、播放头位置、最近一次操作。用户说「这段」「这里」时先调用它。用户给出草稿编号时必须传 draftId，之后你的所有操作只作用于这份草稿。', inputSchema: object({ draftId: { type: 'string', description: '草稿编号，如 draft_xxx；缺省为已锁定的草稿，尚未锁定时为用户最近在看的' } }), annotations: read },
  { name: 'view_frames', description: '渲染成片若干时刻的画面并看图。加了文字、贴纸、画中画或特效之后用来检查效果。', inputSchema: object({ timesMs: { type: 'array', items: ms('时间线毫秒'), minItems: 1, maxItems: 8 }, height: { type: 'integer', minimum: 180, maximum: 720, default: 360 } }, ['timesMs']), annotations: read },
  { name: 'view_asset', description: '把一段原始素材按时间铺成标有时刻的缩略图拼图，用来了解内容、挑选镜头。时刻为素材时间，可用于 sourceStartMs。', inputSchema: object({ assetId: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 24, default: 12 }, fromMs: ms('素材毫秒'), toMs: ms('素材毫秒') }, ['assetId']), annotations: read },
  { name: 'list_smart_tools', description: '列出智能工具及参数：识别字幕、按内容分析、去静音、清理口误、智能调色、转比例、防抖、跟踪、朗读、卡点、一键成片等。', inputSchema: object({}), annotations: read },
  { name: 'run_smart_tool', description: '在网页里运行一个智能工具并把结果写入时间线。先用 list_smart_tools 查看名称和参数。suggest 为 true 时不改时间线，只返回它建议怎么做和判断依据，由你取舍：clean_speech 给出含语气词的完整逐字稿，extract_highlights 给出每段的打分。', inputSchema: object({ name: { type: 'string' }, params: { type: 'object', additionalProperties: true }, suggest: { type: 'boolean', default: false, description: '只给建议，不修改' } }, ['name']), annotations: write },
  { name: 'wait_task', description: '等待尚未完成的任务。其他工具返回 status 为 running 时，用它给出的 taskId 反复调用，直到完成。', inputSchema: object({ taskId: { type: 'string' } }, ['taskId']), annotations: read },
  { name: 'import_media', description: '把本机的视频、图片、音频、字体或 LUT 导入网页里打开的草稿，返回素材 ID。之后用 apply_edits 的 add_clip 放上时间线。', inputSchema: object({ paths: { type: 'array', items: { type: 'string' }, minItems: 1, description: '本机文件路径' } }, ['paths']), annotations: write },
  { name: 'export_video', description: '导出成片到本机文件，格式由扩展名决定（mp4、webm、gif、mp3、m4a、wav）。用户要求导出时使用；你自己要分析声音或画面时，也可以导出到临时文件夹。', inputSchema: object({ path: { type: 'string', description: '输出文件路径，不能是已有的文件' }, shortSide: { type: 'integer', enum: [360, 480, 720, 1080, 1440, 2160], description: '画面短边像素，缺省与画布相同' }, fps: { type: 'integer', minimum: 1, maximum: 60 }, fromMs: ms('缺省从头'), toMs: ms('缺省到尾') }, ['path']), annotations: write },
  { name: 'show_in_editor', description: '在网页里把播放头移到某一刻，并可选中片段，指给用户看。', inputSchema: object({ timeMs: ms('时间线毫秒'), clipIds: { type: 'array', items: { type: 'string' } } }), annotations: read },
  { name: 'list_browser_drafts', description: '列出网页首页里的全部草稿。', inputSchema: object({}), annotations: read },
  { name: 'open_draft', description: '换到另一份草稿并在网页里打开它，之后的操作都作用于它。只在用户明确要求换草稿，或网页停在首页时使用。', inputSchema: object({ draftId: { type: 'string' } }, ['draftId']), annotations: write },
];
/** 同时支持草稿文件与网页的工具，不给 file 时操作网页 */
export const isLiveTool = (name: string): boolean => LIVE_TOOLS.some((t) => t.name === name);
