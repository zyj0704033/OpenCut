import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** 界面导出的工程文件（.opencut）是标准 tar：draft.json 加素材。只读写其中的草稿，素材原样保留 */
export const isPackage = (path: string): boolean => path.endsWith('.opencut');
export class FileError extends Error { override name = 'FileError'; }

const BLOCK = 512, padded = (n: number) => Math.ceil(n / BLOCK) * BLOCK;
/** 找到 draft.json 所在位置，不读取素材 */
async function locate(file: FileHandle, size: number, path: string): Promise<{ header: Buffer; at: number; size: number }> {
  const header = Buffer.alloc(BLOCK);
  for (let at = 0; at + BLOCK <= size;) {
    await file.read(header, 0, BLOCK, at);
    if (header.every((b) => b === 0)) break;
    const sum = parseInt(header.toString('latin1', 148, 156), 8), actual = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    if (sum !== actual) throw new FileError(`${path}：工程文件已损坏`);
    const length = header[124]! & 0x80 ? header.subarray(125, 136).reduce((n, b) => n * 256 + b, 0) : parseInt(header.toString('latin1', 124, 135), 8) || 0;
    if (header.toString('utf8', 0, 100).replace(/\0.*$/s, '') === 'draft.json') return { header, at, size: length };
    at += BLOCK + padded(length);
  }
  throw new FileError(`${path}：不是 OpenCut 工程文件`);
}
export async function readDraftText(path: string): Promise<string> {
  if (!isPackage(path)) return readFile(path, 'utf8');
  const file = await open(path, 'r');
  try {
    const entry = await locate(file, (await file.stat()).size, path), data = Buffer.alloc(entry.size);
    await file.read(data, 0, entry.size, entry.at + BLOCK);
    return data.toString('utf8');
  } finally { await file.close(); }
}
/** 先写临时文件再改名：中途出错或同时读取都不会看到半个文件。from 为提供素材的原工程文件 */
export async function writeDraftText(path: string, text: string, from = path): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    if (isPackage(path)) {
      const file = await open(from, 'r');
      let entry, size;
      try { size = (await file.stat()).size; entry = await locate(file, size, from); } finally { await file.close(); }
      const data = Buffer.from(text), head = entry.header;
      head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'latin1');
      head.write('        ', 148, 'latin1');
      head.write(`${head.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
      const rest = entry.at + BLOCK + padded(entry.size), at = entry.at;
      await pipeline(Readable.from((async function* () {
        if (at > 0) yield* createReadStream(from, { end: at - 1 });
        yield head; yield data; yield Buffer.alloc(padded(data.length) - data.length);
        if (rest < size) yield* createReadStream(from, { start: rest });
      })()), createWriteStream(tmp));
    } else await writeFile(tmp, text);
    await rename(tmp, path);
  } catch (e) { await rm(tmp, { force: true }); throw e; }
}
