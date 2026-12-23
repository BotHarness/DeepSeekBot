import type { Context } from '@deepseek-ai/cordis';
import { type Session, SessionId } from '@deepseek-ai/dsh-session';
import { describe, expect, it, vi } from 'vitest';

import {
  type EngineSessionPersistence,
  type EngineSessionStore,
  openEngineDshSession,
} from '../src/engines/engine-dsh-session.js';
import { hostSessionPersistence, hostSessionStore } from '../src/runtime/native-agent-compat.js';
import { memoryDsh } from './fixtures/engine-dsh.js';

function dataHost(options: { refusePrepare?: boolean } = {}) {
  const dsh = memoryDsh();
  const calls: string[] = [];
  const stored = new Set<string>();
  const metas: unknown[] = [];
  const data = (id: string) => ({
    id,
    flush: vi.fn(async () => void calls.push('data.flush')),
    close: vi.fn(async () => void calls.push('data.close')),
  });
  const live = new Map<string, Session>();
  const services: Record<string, unknown> = {
    sessionPersistence: {
      stat: async (id: string) => (stored.has(id) ? {} : undefined),
      create: async () => {
        throw new Error('the Engine must not write the log itself');
      },
      open: async () => {
        throw new Error('the Engine must not write the log itself');
      },
    },
    sessionData: {
      create: async (id: string, meta: unknown) => {
        calls.push('data.create');
        metas.push(meta);
        stored.add(id);
        return data(id);
      },
      open: async (id: string, open: { mode: string }) => {
        calls.push(`data.open:${open.mode}`);
        return data(id);
      },
    },
  };
  const ctx = {
    get: (name: string) => services[name],
    sessions: {
      prepare: (source: unknown, prepare: { mode: string }) => {
        if (typeof source === 'string') throw new TypeError('data.id is not available');
        if (options.refusePrepare) throw new Error('refused');
        calls.push(`prepare:${prepare.mode}`);
        return dsh.store.prepare(SessionId((source as { id: string }).id), {});
      },
      enter: (session: Session) => {
        calls.push('enter');
        live.set(session.id, session);
        return () => {
          calls.push('detach');
          live.delete(session.id);
        };
      },
      announce: () => calls.push('announce'),
      get: (id: string) => live.get(id),
      flush: async () => true,
    },
  } as unknown as Context;
  return {
    calls,
    metas,
    open: (lineage?: { parentSession: string; delegationDepth: number }) =>
      openEngineDshSession(
        hostSessionStore<EngineSessionStore>(ctx)!,
        hostSessionPersistence<EngineSessionPersistence>(ctx)!,
        'engine-session',
        '/tmp',
        lineage,
      ),
  };
}

describe('Engine Sessions on Hosts with Session data (DSH 0.3)', () => {
  it('creates a Session, saves it before it is visible and releases it on close', async () => {
    const host = dataHost();
    const opened = await host.open();
    expect(opened.session.id).toBe('engine-session');
    expect(host.metas).toEqual([{ cwd: '/tmp' }]);
    expect(host.calls).toEqual([
      'data.create',
      'prepare:create',
      'data.flush',
      'enter',
      'announce',
    ]);
    await expect(host.open()).rejects.toThrow('is live in another runner');
    await opened.close();
    expect(host.calls.slice(-2)).toEqual(['detach', 'data.close']);
  });

  it('restores a stored Session instead of creating it again', async () => {
    const host = dataHost();
    await (await host.open()).close();
    host.calls.length = 0;
    await (await host.open()).close();
    expect(host.calls).toEqual([
      'data.open:write',
      'prepare:restore',
      'data.flush',
      'enter',
      'announce',
      'detach',
      'data.close',
    ]);
  });

  it('keeps the parent of an Engine subagent', async () => {
    const host = dataHost();
    await host.open({ parentSession: 'parent', delegationDepth: 2 });
    expect(host.metas).toEqual([
      { cwd: '/tmp', parentSession: 'parent', origin: 'subagent', delegationDepth: 2 },
    ]);
  });

  it('releases the Session data when the Host refuses the Session', async () => {
    const host = dataHost({ refusePrepare: true });
    await expect(host.open()).rejects.toThrow('refused');
    expect(host.calls).toEqual(['data.create', 'data.close']);
  });
});
