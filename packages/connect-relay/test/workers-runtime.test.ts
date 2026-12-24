import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const wrangler = createRequire(createRequire(import.meta.url).resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions, Response: WorkerResponse } = wrangler('miniflare');

const ENTRY = `
import { createOfferHandler } from './relay-offers.js';
import { createActivityApns } from './activity-apns.js';
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/offer') {
      const offer = createOfferHandler({
        options: { hostKey: async () => 'host-key' },
        now: () => new Date(),
        touch: async () => {},
        hostname: () => url.searchParams.get('host'),
      });
      return offer({ id: 'haaaaaaaaaaab', tunnel_id: 'tunnel' }, 'user_alice', request);
    }
    const sender = createActivityApns(await request.json());
    return new Response(await sender.send({
      token: 'a'.repeat(64), source: 'abcd12', state: 'completed', updatedAt: 1,
      locale: 'en', timestamp: 1, terminal: true,
    }));
  },
};`;

describe('Connect relay on the Workers runtime', () => {
  const reached: string[] = [];
  let worker: InstanceType<typeof Miniflare>;

  beforeAll(async () => {
    const bundle = await build({
      stdin: {
        contents: ENTRY,
        resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      write: false,
    });
    worker = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0]!.text,
        compatibilityDate: '2026-09-15',
        outboundService: (request: Request) => {
          const { hostname } = new URL(request.url);
          reached.push(hostname);
          if (hostname === 'moved.example')
            return new WorkerResponse(null, {
              status: 302,
              headers: { location: 'https://elsewhere.example/' },
            });
          return WorkerResponse.json({
            host: { id: 'pairing-host-1', name: 'Studio Mac' },
            encryption: {
              protocol: 'connect-noise-xk-v1',
              publicKey: 'ab'.repeat(32),
            },
          });
        },
      }),
    );
    await worker.ready;
  }, 30_000);
  afterAll(() => worker?.dispose());

  const offer = (host: string) =>
    worker.dispatchFetch(`https://relay.example/offer?host=${host}`, {
      method: 'POST',
      body: JSON.stringify({
        verifierHash: Buffer.alloc(32, 7).toString('base64url'),
      }),
    });

  it('reaches the Host for a phone offer', async () => {
    const reply = await offer('host.example');
    expect(await reply.json()).toMatchObject({
      host: { id: 'pairing-host-1' },
    });
    expect(reply.status).toBe(200);
  });

  it('refuses a redirecting Host without following it', async () => {
    const reply = await offer('moved.example');
    expect(reply.status).toBe(502);
    expect(await reply.json()).toEqual({
      error: { code: 'host-refused', cause: 'http-302' },
    });
    expect(reached).not.toContain('elsewhere.example');
  });

  it('reaches APNs for a Live Activity update', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
    const reply = await worker.dispatchFetch('https://relay.example/activity', {
      method: 'POST',
      body: JSON.stringify({
        teamId: 'TEAM123456',
        keyId: 'KEY1234567',
        privateKey: `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString('base64')}\n-----END PRIVATE KEY-----`,
        bundleIdentifier: 'app.deepseekbot.mobile',
        environment: 'sandbox',
      }),
    });
    expect(await reply.text()).toBe('sent');
    expect(reached).toContain('api.sandbox.push.apple.com');
  });
});
