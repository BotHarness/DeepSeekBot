import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ensureMemoryRepository } from '../src/memory/repository.js';
import { createTempRoot } from './helpers.js';
import { createTestRegistry, registryDatabase } from './registry-fixture.js';

const modeOf = (path: string): number => statSync(path).mode & 0o7777;

function fixture() {
  const root = createTempRoot('botharness-private-memory-');
  const rootDir = join(root, 'bots');
  mkdirSync(rootDir);
  const open = () =>
    createTestRegistry({
      rootDir,
      database: registryDatabase(root),
      initializeMemory: (memoryDir) => {
        const result = ensureMemoryRepository({ memoryDir });
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      },
    });
  return { root, rootDir, open };
}

describe.skipIf(process.platform === 'win32')('Memory folder access for other accounts', () => {
  it('creates a Memory folder that only its owner can open, in both locations', () => {
    const { root, rootDir, open } = fixture();
    const chosen = join(root, 'chosen');
    mkdirSync(chosen);
    chmodSync(chosen, 0o755);
    const registry = open();
    expect(registry.create({ slug: 'atlas', displayName: 'Atlas' }).ok).toBe(true);
    expect(registry.create({ slug: 'mira', displayName: 'Mira', memoryLocation: chosen }).ok).toBe(
      true,
    );
    expect(modeOf(join(rootDir, 'atlas', 'memory'))).toBe(0o700);
    expect(modeOf(join(chosen, 'mira'))).toBe(0o700);
    expect(modeOf(chosen)).toBe(0o755);
  });

  it.each([0o755, 0o775])('closes an existing Memory folder with mode %o at start', (mode) => {
    const { rootDir, open } = fixture();
    open().create({ slug: 'atlas', displayName: 'Atlas' });
    const memory = join(rootDir, 'atlas', 'memory');
    chmodSync(memory, mode);
    open();
    expect(modeOf(memory)).toBe(0o700);
  });

  it('keeps a folder that was shared on purpose or that Tobs did not create', () => {
    const { root, rootDir, open } = fixture();
    const linked = join(root, 'linked');
    mkdirSync(linked);
    chmodSync(linked, 0o755);
    const registry = open();
    registry.create({ slug: 'atlas', displayName: 'Atlas' });
    registry.create({ slug: 'mira', displayName: 'Mira', memoryDir: linked });
    const memory = join(rootDir, 'atlas', 'memory');
    chmodSync(memory, 0o2770);
    open();
    expect(modeOf(memory)).toBe(0o2770);
    expect(modeOf(linked)).toBe(0o755);
  });
});
