import type { Context } from '@deepseek-ai/cordis';
import { stat } from 'node:fs/promises';

import type { DshWorkspace, DshWorkspaceLookup } from './grants.js';

interface NativeWorkspace extends Pick<DshWorkspace, 'id' | 'title'> {
  readonly path?: string;
  readonly defaultEnvironmentId?: string;
  status?(): ReturnType<DshWorkspace['status']>;
}

interface NativeWorkspaceRegistry {
  readonly archivedSessionIds?: readonly string[];
  readonly environments?: { mainDirectory(environmentId: string): string };
  get(id: string): NativeWorkspace | undefined;
  list(): readonly NativeWorkspace[];
  create(path: string, title?: string): Promise<NativeWorkspace>;
}

export interface NativeWorkspaces extends DshWorkspaceLookup {
  create(path: string, title?: string): Promise<DshWorkspace>;
}

async function directoryStatus(path: string): ReturnType<DshWorkspace['status']> {
  try {
    return (await stat(path)).isDirectory() ? 'ok' : 'missing-dir';
  } catch {
    return 'missing-dir';
  }
}

export function readNativeWorkspaces(registry: NativeWorkspaceRegistry): NativeWorkspaces {
  const view = (workspace: NativeWorkspace): DshWorkspace => {
    const path =
      workspace.path ??
      (workspace.defaultEnvironmentId === undefined
        ? undefined
        : registry.environments?.mainDirectory(workspace.defaultEnvironmentId));
    if (path === undefined) throw new Error('DSH Workspace has no main directory');
    return {
      id: workspace.id,
      path,
      title: workspace.title,
      status: () => workspace.status?.() ?? directoryStatus(path),
    };
  };
  return {
    get archivedSessionIds() {
      return registry.archivedSessionIds ?? [];
    },
    get(id) {
      const workspace = registry.get(id);
      return workspace === undefined ? undefined : view(workspace);
    },
    list: () => registry.list().map(view),
    create: async (path, title) =>
      view(await (title === undefined ? registry.create(path) : registry.create(path, title))),
  };
}

export function nativeWorkspaces(ctx: Context): NativeWorkspaces | undefined {
  const registry = ctx.get('workspaceRegistry') as unknown as NativeWorkspaceRegistry | undefined;
  return registry === undefined ? undefined : readNativeWorkspaces(registry);
}
