// 并行检查所有工作区与测试的类型
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const projects = [...['packages', 'apps'].flatMap((d) => readdirSync(join(root, d)).map((n) => `${d}/${n}`)), 'tests'].filter((p) => existsSync(join(root, p, 'tsconfig.json')));
const codes = await Promise.all(projects.map((p) => new Promise((resolve) => {
  spawn(join(root, 'node_modules/.bin/tsc'), ['-p', p, '--noEmit'], { cwd: root, stdio: 'inherit' }).on('exit', resolve);
})));
process.exit(codes.some(Boolean) ? 1 : 0);
