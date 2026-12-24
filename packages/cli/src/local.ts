import type { IncomingMessage } from 'node:http';

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
/** Host 必须是本机：防止别的域名解析到 127.0.0.1 后冒充同源 */
export const isLocal = ({ headers, socket }: IncomingMessage): boolean => /^(::1|127\.|::ffff:127\.)/.test(socket.remoteAddress ?? '') && LOCAL.test(headers.host ?? '');
/** 其他网站也能向本机端口发请求，只放行本应用自己的页面 */
export const isSameOrigin = ({ headers }: IncomingMessage): boolean => {
  const site = headers['sec-fetch-site'];
  return (!headers.origin || headers.origin === `http://${headers.host}`) && (!site || site === 'same-origin');
};
