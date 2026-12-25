import type { AppRegistry } from '@/contracts';
import { ArenaPage } from './ui/index.ts';

export function register(app: AppRegistry): void { app.region('arena', ArenaPage); }
