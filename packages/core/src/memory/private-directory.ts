import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const OWNER_ONLY = 0o700;
const PERMISSION_BITS = 0o7777;
const USUAL_OPEN_MODES: ReadonlySet<number> = new Set([0o755, 0o775]);

export function createMemoryDirectory(path: string, { withParents = true } = {}): void {
  const target = process.platform === 'win32' ? resolve(path) : path.replace(/(?:\/\.?)+$/, '');
  if (withParents) mkdirSync(dirname(target), { recursive: true });
  mkdirSync(target, { mode: OWNER_ONLY });
}

export function restrictMemoryDirectory(path: string): boolean {
  const userId = process.getuid?.();
  if (userId === undefined) return false;
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== userId) return false;
  if (!USUAL_OPEN_MODES.has(stat.mode & PERMISSION_BITS)) return false;
  chmodSync(path, OWNER_ONLY);
  return true;
}
