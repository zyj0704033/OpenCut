#!/usr/bin/env node
import { main } from './cli.ts';

// 读取方提前关闭管道（如 opencut inspect … | head）是正常情况
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
process.exitCode = await main(process.argv.slice(2));
