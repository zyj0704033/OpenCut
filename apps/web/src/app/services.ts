import type { AppServices } from '@/contracts';

let current: AppServices | null = null;
export function setServices(services: AppServices): void { current = services; }
/** 应用服务，启动完成后任何模块都可调用（模块顶层除外） */
export function services(): AppServices {
  if (!current) throw new Error('服务尚未初始化：不要在模块顶层调用 services()');
  return current;
}
