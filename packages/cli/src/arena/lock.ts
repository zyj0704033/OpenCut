/**
 * 早期版本的 MCP 不能在启动时锁定草稿，有可能改到用户正在看的那一份。
 * 启动它们时用 node --import 'lock.ts?draft=编号' 先载入这里，给每个请求带上草稿编号。
 */
const draft = new URL(import.meta.url).searchParams.get('draft'), send = globalThis.fetch;
globalThis.fetch = (input, init) => send(input, String(input).endsWith('/api/live/call') && typeof init?.body === 'string' ? { ...init, body: JSON.stringify({ ...JSON.parse(init.body) as object, draft }) } : init);
export {};
