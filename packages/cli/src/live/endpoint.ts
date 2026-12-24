import { homedir } from 'node:os';
import { join } from 'node:path';

/** 登记本机服务地址与口令的目录，只有当前用户能读 */
export const endpointDir = (): string => process.env.OPENCUT_HOME ?? join(homedir(), '.opencut');
export const endpointPath = (port: number): string => join(endpointDir(), `live-${port}.json`);
export const portOf = (file: string): number | null => { const m = /^live-(\d+)\.json$/.exec(file); return m ? Number(m[1]) : null; };
