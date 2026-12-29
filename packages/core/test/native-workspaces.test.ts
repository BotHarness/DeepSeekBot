import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { readNativeWorkspaces } from '../src/workspaces/native-workspaces.js';
import { createTempRoot } from './helpers.js';

function dsh04(path: string) {
  const workspace = { id: 'w1', title: 'Project', defaultEnvironmentId: 'e1' };
  return {
    archivedSessionIds: ['s1'],
    environments: {
      mainDirectory: vi.fn((id: string) => (id === 'e1' ? path : 'unknown')),
    },
    get: (id: string) => (id === 'w1' ? workspace : undefined),
    list: () => [workspace],
    create: vi.fn(async () => workspace),
  };
}

it('reads a DSH 0.4 Workspace directory from its default environment', async () => {
  const path = join(createTempRoot('native-workspaces-'), 'project');
  mkdirSync(path);
  const registry = dsh04(path);
  const workspaces = readNativeWorkspaces(registry);

  expect(workspaces.archivedSessionIds).toEqual(['s1']);
  expect(workspaces.get('missing')).toBeUndefined();
  expect(workspaces.get('w1')).toMatchObject({
    id: 'w1',
    path,
    title: 'Project',
  });
  expect(workspaces.list()).toMatchObject([{ id: 'w1', path, title: 'Project' }]);
  await expect(workspaces.create(path, 'Tob')).resolves.toMatchObject({
    id: 'w1',
    path,
  });
  expect(registry.create).toHaveBeenLastCalledWith(path, 'Tob');
  await workspaces.create(path);
  expect(registry.create).toHaveBeenLastCalledWith(path);

  const workspace = workspaces.get('w1')!;
  await expect(workspace.status()).resolves.toBe('ok');
  rmSync(path, { recursive: true });
  await expect(workspace.status()).resolves.toBe('missing-dir');
  writeFileSync(path, '');
  await expect(workspace.status()).resolves.toBe('missing-dir');
});

it('keeps the path and status an older DSH Workspace reports', async () => {
  class NativeWorkspace {
    readonly id = 'w1';
    readonly title = 'Project';
    get path() {
      return '/projects/one';
    }
    async status() {
      return this.path === '/projects/one' ? ('ok' as const) : ('missing-dir' as const);
    }
  }
  const workspace = new NativeWorkspace();
  const workspaces = readNativeWorkspaces({
    get: () => workspace,
    list: () => [workspace],
    create: async () => workspace,
  });

  expect(workspaces.list()).toMatchObject([{ id: 'w1', path: '/projects/one', title: 'Project' }]);
  await expect(workspaces.get('w1')!.status()).resolves.toBe('ok');
});

it('refuses a Workspace without a directory instead of returning an empty path', () => {
  const workspace = { id: 'w1', title: 'Project' };
  const workspaces = readNativeWorkspaces({
    get: () => workspace,
    list: () => [workspace],
    create: async () => workspace,
  });

  expect(() => workspaces.get('w1')).toThrow('DSH Workspace has no main directory');
});
