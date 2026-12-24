/** 渲染中发现、需要告诉用户的问题。引擎可能运行在 Worker 中，不直接弹提示，由应用层订阅 */
const listeners = new Set<(message: string) => void>(), told = new Set<string>();
export function onRenderProblem(listener: (message: string) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** 同一问题只说一次，不随每帧重复 */
export function reportProblem(key: string, message: string): void {
  if (told.has(key)) return;
  told.add(key);
  for (const l of listeners) l(message);
}
