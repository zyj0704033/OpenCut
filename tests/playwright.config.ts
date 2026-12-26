import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { launchOptions } from './support/chrome.ts';

/**
 * 默认先构建一份独立产物再测试：不受他人正在编辑的代码热更新影响。
 * E2E_DIR 可指向草稿目录里的临时用例（目录需有 type=module 的 package.json 和 node_modules 链接）。
 * E2E_PORT 指定端口（多人同时测试时各用各的）；E2E_URL 直接测试已在运行的服务，如本地 dev。
 */
const port = Number(process.env.E2E_PORT ?? 8710);
const url = process.env.E2E_URL ?? `http://127.0.0.1:${port}`;
const root = join(import.meta.dirname, '..');
const outDir = join(process.env.E2E_TMP ?? tmpdir(), `opencut-e2e-${port}`);

export default defineConfig({
  testDir: process.env.E2E_DIR ?? './e2e',
  outputDir: join(outDir, 'results'),
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: Number(process.env.E2E_WORKERS ?? 1),
  fullyParallel: false,
  forbidOnly: true,
  reporter: [['list']],
  use: { baseURL: url, viewport: { width: 1440, height: 900 }, launchOptions, locale: 'zh-CN', screenshot: 'only-on-failure', acceptDownloads: true },
  ...(process.env.E2E_URL ? {} : {
    webServer: { command: `npx vite build --outDir ${outDir}/dist --emptyOutDir --logLevel warn && node ${join(root, 'tests/support/serve.mjs')} ${outDir}/dist ${port}`, cwd: join(root, 'apps/web'), url, timeout: 120_000, reuseExistingServer: false,
      // 评测会启动 claude 与 codex：换成假的，测试绝不花真实的模型额度
      env: { PATH: `${join(root, 'tests/support/agents')}${delimiter}${process.env.PATH}` } },
  }),
});
