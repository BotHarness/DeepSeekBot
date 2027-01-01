import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const OWNER_ONLY = 0o700;
const PERMISSION_BITS = 0o7777;
const USUAL_OPEN_MODES: ReadonlySet<number> = new Set([0o755, 0o775]);

export function createMemoryDirectory(path: string, { withParents = true } = {}): void {
  if (withParents) mkdirSync(dirname(path), { recursive: true });
  mkdirSync(path, { mode: OWNER_ONLY });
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
