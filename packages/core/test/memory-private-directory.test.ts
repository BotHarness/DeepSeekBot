import { chmodSync, mkdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createMemoryDirectory } from '../src/memory/private-directory.js';
import { ensureMemoryRepository } from '../src/memory/repository.js';
import { createCore } from '../src/plugin.js';
import { createTempRoot } from './helpers.js';
import { createTestRegistry, registryDatabase } from './registry-fixture.js';

const modeOf = (path: string): number => statSync(path).mode & 0o7777;

function fixture() {
  const root = createTempRoot('botharness-private-memory-');
  const rootDir = join(root, 'bots');
  mkdirSync(rootDir);
  const open = ({ restrictMemory = true } = {}) =>
    createTestRegistry({
      rootDir,
      restrictMemory,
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

  it('accepts a linked path that ends in a dot', () => {
    const { root, open } = fixture();
    const linked = join(root, 'new');
    expect(open().create({ slug: 'mira', displayName: 'Mira', memoryDir: `${linked}/.` }).ok).toBe(
      true,
    );
    expect(modeOf(linked)).toBe(0o700);
  });

  it('follows a link in the middle of the path', () => {
    const { root } = fixture();
    mkdirSync(join(root, 'real', 'sub'), { recursive: true });
    symlinkSync(join(root, 'real', 'sub'), join(root, 'link'));
    createMemoryDirectory(`${root}/link/../memory`);
    expect(modeOf(join(root, 'real', 'memory'))).toBe(0o700);
  });

  it('changes nothing when only a backup restore opens the Registry', () => {
    const { rootDir, open } = fixture();
    open().create({ slug: 'atlas', displayName: 'Atlas' });
    const memory = join(rootDir, 'atlas', 'memory');
    chmodSync(memory, 0o755);
    open({ restrictMemory: false });
    expect(modeOf(memory)).toBe(0o755);
  });

  it('closes an open Memory folder when the Host starts', async () => {
    const dshHome = createTempRoot('botharness-private-memory-host-');
    const run = async (work: (core: ReturnType<typeof createCore>) => void) => {
      const core = createCore({ dshHome });
      work(core);
      await core.runtime.whenIdle();
      await core.runtime.close();
      core.operationalDatabase.close();
    };
    let memory = '';
    await run((core) => {
      core.registry.create({ slug: 'atlas', displayName: 'Atlas' });
      memory = core.registry.memoryDirFor('atlas')!;
    });
    chmodSync(memory, 0o755);
    await run(() => undefined);
    expect(modeOf(memory)).toBe(0o700);
  });
});
