import { Context } from '@deepseek-ai/cordis';
import { afterEach, expect, it, vi } from 'vitest';

import type { ConnectorService } from '../src/connectors/service.js';
import { mountDeviceGateway } from '../src/features/environments/mount-gateway.js';
import { connectorCallback, mountConnectors } from '../src/features/connectors/plugin.js';

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

function host() {
  const ctx = new Context();
  contexts.push(ctx);
  const webServer = {
    port: 1,
    getOrigin: () => 'http://127.0.0.1:1',
    register: vi.fn(() => () => undefined),
    registerUpgrade: vi.fn(() => () => undefined),
  };
  ctx.provide('webServer', webServer);
  ctx.provide('tools', { guard: () => () => undefined });
  const decide = (method: string, path: string) =>
    Reflect.apply(ctx.bail, ctx, [
      'webserver/authorize',
      { method, url: new URL(path, 'http://phone.example'), transport: 'http' },
      'anonymous',
    ]);
  return { ctx, webServer, decide };
}

it('the mounted phone gateway answers for its own routes on DSH 0.3', () => {
  const { ctx, webServer, decide } = host();
  const options = {
    webServer,
    pairing: { host: () => ({ id: 'h', name: 'Host' }) },
    delivery: () => ({ push: undefined, activity: undefined }),
    account: { verifyOffer: vi.fn() },
  };
  Reflect.apply(mountDeviceGateway, undefined, [ctx, ctx, options]);
  expect(decide('POST', '/botharness-device/pair')).toEqual({ kind: 'allow' });
  expect(decide('POST', '/api/session/list')).toBeUndefined();
});

it('the mounted sign-in callback answers for its own routes on DSH 0.3', async () => {
  const { ctx, decide } = host();
  mountConnectors(
    ctx,
    { contributeBotAgentSetup: () => () => undefined } as never,
    { onChange: () => () => undefined } as unknown as ConnectorService,
    connectorCallback(),
  );
  await vi.waitFor(() =>
    expect(decide('GET', '/botharness/connectors/oauth/callback')).toEqual({ kind: 'allow' }),
  );
  expect(decide('GET', '/api/botharness/devices')).toBeUndefined();
});
