// Minimal, safe zip reader (stored and deflate entries only). No dependency beyond node:zlib.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxFiles: 500, maxFileBytes: 50 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024 };

export class ZipError extends Error {}

interface Entry {
  name: string;
  method: number;
  compSize: number;
  size: number;
  offset: number;
}

const SKIP = (name: string): boolean => name.split('/').some((s) => s === '__MACOSX' || s === '.DS_Store' || s === 'Thumbs.db');

/** Clean entry name, or throws on an absolute path, drive letter, NUL byte or any ".." segment. */
export function safeEntryName(raw: string): string {
  if (raw.includes('\0')) throw new ZipError(`zip entry "${raw}" has an unsafe path`);
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new ZipError(`zip entry "${raw}" has an unsafe path`);
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new ZipError(`zip entry "${raw}" has an unsafe path`);
  return parts.join('/');
}

function readEntries(buf: Buffer, limits: ZipLimits): Entry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('not a readable zip file');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('zip64 files are not supported');
  if (count > limits.maxFiles) throw new ZipError(`zip holds ${count} entries, the limit is ${limits.maxFiles}`);
  const entries: Entry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('zip directory is damaged');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
    if (flags & 1) throw new ZipError('encrypted zip files are not supported');
    entries.push({ name, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Extracts `zipPath` into `destDir`. Returns the relative paths written. Throws ZipError on any violation. */
export async function extractZip(zipPath: string, destDir: string, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<string[]> {
  const buf = await fs.readFile(zipPath);
  const entries = readEntries(buf, limits);
  const root = path.resolve(destDir);
  const plan: { rel: string; entry: Entry }[] = [];
  let total = 0;
  for (const e of entries) {
    const rel = safeEntryName(e.name); // checked for every entry, including folders and skipped ones
    if (e.name.endsWith('/') || e.name.endsWith('\\') || rel === '' || SKIP(rel)) continue;
    if (e.size > limits.maxFileBytes) throw new ZipError(`zip entry "${e.name}" is larger than ${limits.maxFileBytes} bytes`);
    total += e.size;
    if (total > limits.maxTotalBytes) throw new ZipError(`zip expands to more than ${limits.maxTotalBytes} bytes`);
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw new ZipError(`zip entry "${e.name}" has an unsafe path`);
    plan.push({ rel, entry: e });
  }
  if (plan.length > limits.maxFiles) throw new ZipError(`zip holds ${plan.length} files, the limit is ${limits.maxFiles}`);

  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
  const written: string[] = [];
  for (const { rel, entry: e } of plan) {
    if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw new ZipError(`zip entry "${e.name}" is damaged`);
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(start, start + e.compSize);
    let data: Buffer;
    if (e.method === 0) data = Buffer.from(raw);
    else if (e.method === 8) {
      try {
        data = inflateRawSync(raw, { maxOutputLength: e.size + 1 });
      } catch {
        throw new ZipError(`zip entry "${e.name}" could not be unpacked`);
      }
    } else throw new ZipError(`zip entry "${e.name}" uses an unsupported compression method`);
    if (data.length !== e.size) throw new ZipError(`zip entry "${e.name}" does not match its declared size`);
    const target = path.join(root, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    written.push(rel);
  }
  return written;
}
