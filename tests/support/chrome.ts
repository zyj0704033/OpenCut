import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LaunchOptions } from 'playwright';

const local = join(homedir(), '.local/share/opencut-tools/chrome.sh');
/** 真实 Chrome（含 H.264）。可用 CHROME_PATH 指定；都没有时用系统 Chrome */
const executablePath = process.env.CHROME_PATH ?? (existsSync(local) ? local : undefined);

export const launchOptions: LaunchOptions = {
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
};
