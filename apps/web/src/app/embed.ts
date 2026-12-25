/**
 * 评测里每个选手一个 iframe，加载同一个应用的精简布局：只有画面和时间线，不接受手动操作。
 * live：正在比赛，本机的 Agent 会改它；view：只供回看，不占用编辑权，也不连本机服务。
 */
const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const embed: 'live' | 'view' | null = !params.has('embed') ? null : params.get('embed') === 'live' ? 'live' : 'view';
/** 界面偏好与主窗口共用一份存储：精简布局里的缩放等变化不写回去。须在各偏好读取之前执行，因此由 main.tsx 最先引入 */
if (embed) Storage.prototype.setItem = Storage.prototype.removeItem = () => undefined;
