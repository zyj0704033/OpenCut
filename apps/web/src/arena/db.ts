import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ArenaCase, Contender, Round, Trial, Vote } from './types.ts';

/** 评测记录单独一个库；草稿仍在原来的草稿库里 */
export interface Records { cases: ArenaCase; contenders: Contender; rounds: Round; trials: Trial; votes: Vote }
type Table = keyof Records;
const TABLES: readonly Table[] = ['cases', 'contenders', 'rounds', 'trials', 'votes'];
type Schema = DBSchema & { [K in Table]: { key: string; value: Records[K] } };

let db: Promise<IDBPDatabase<Schema>> | null = null;
const open = () => (db ??= openDB<Schema>('opencut-arena', 1, { upgrade(d) { for (const t of TABLES) d.createObjectStore(t, { keyPath: 'id' }); } }));

export async function readAll(): Promise<{ [K in Table]: Records[K][] }> {
  const d = await open(), [cases, contenders, rounds, trials, votes] = await Promise.all([d.getAll('cases'), d.getAll('contenders'), d.getAll('rounds'), d.getAll('trials'), d.getAll('votes')]);
  return { cases, contenders, rounds, trials, votes };
}
export async function put<K extends Table>(table: K, record: Records[K]): Promise<void> { await (await open()).put(table, record); }
export async function drop(table: Table, ids: readonly string[]): Promise<void> {
  const tx = (await open()).transaction(table, 'readwrite');
  await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
}
