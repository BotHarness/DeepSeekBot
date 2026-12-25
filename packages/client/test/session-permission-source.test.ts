// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...(await import('./primitive-mocks.js')).shellPrimitives(),
}));
vi.mock('../src/client/internal-tour.js', () => ({
  startInternalTour: () => () => {},
}));

import type { SessionBotOwner } from '../src/client/bridge.js';
import { zhTranslate } from '../src/client/locale.js';
import {
  SessionPermissionSource,
  SessionReturnAction,
} from '../src/client/session-return-action.js';

async function mounted(
  work: (render: (node: never) => Promise<void>, host: HTMLElement) => Promise<void>,
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await work((node) => act(async () => root.render(node)), host);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

describe('Session permission source', () => {
  it('replaces the permission picker only while a Bot chat Session is open', async () => {
    const release = vi.fn();
    const lockPermission = vi.fn(() => release);
    const owners: Record<string, SessionBotOwner | undefined> = {
      chat: { botSlug: 'ada', displayName: 'Ada', role: 'orchestrator' },
      task: { botSlug: 'ada', displayName: 'Ada', role: 'assignment' },
    };
    const header = (sessionId: string) =>
      createElement(SessionReturnAction, {
        sessionId,
        resolveOwner,
        returnToBot,
        lockPermission,
        t: zhTranslate,
      } as never) as never;
    const resolveOwner = async (sessionId: string) => owners[sessionId];
    const returnToBot = async () => undefined;
    await mounted(async (render) => {
      await render(header('native'));
      await render(header('task'));
      expect(lockPermission).not.toHaveBeenCalled();
      await render(header('chat'));
      expect(lockPermission).toHaveBeenCalledExactlyOnceWith('ada');
      expect(release).not.toHaveBeenCalled();
      await render(header('native'));
      expect(release).toHaveBeenCalledOnce();
    });
  });

  it('opens the Bot access settings and reports a failure', async () => {
    const openAccess = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('unavailable'));
    await mounted(async (render, host) => {
      await render(
        createElement(SessionPermissionSource, {
          openAccess,
          t: zhTranslate,
        } as never) as never,
      );
      const button = host.querySelector('button')!;
      expect(button.textContent).toContain(zhTranslate('sessions.permission.managed'));
      await act(async () => button.click());
      expect(button.textContent).toContain(zhTranslate('sessions.permission.failed'));
      await act(async () => button.click());
      expect(openAccess).toHaveBeenCalledTimes(2);
      expect(button.textContent).toContain(zhTranslate('sessions.permission.managed'));
    });
  });
});
