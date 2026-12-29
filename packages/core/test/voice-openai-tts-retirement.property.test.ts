import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';

import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { VoiceProviders } from '../src/voice/providers.js';
import { createTempRoot } from './helpers.js';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const OPENAI = 'https://api.openai.com/v1';
const RETIRED = 'OpenAI stopped text to speech on 2027-01-06';

async function fixture() {
  const root = createTempRoot('voice-retirement-');
  const ctx = new Context();
  const fiber = ctx.plugin(LocalCredentialProvider, {
    path: join(root, '.credentials.yaml'),
    watch: false,
  });
  await fiber.await();
  const owner = mountOperationalDatabase({ dshHome: root, schemaPlan: BOT_HARNESS_SCHEMA_PLAN });
  cleanup.push(async () => {
    owner.close();
    await fiber.dispose();
  });
  const world = { now: new Date('2026-12-29T00:00:00.000Z'), status: 200 };
  const database = attachOperationalModule(owner, 'voice');
  const providers = new VoiceProviders({
    database,
    credentials: () => ctx.credentials,
    now: () => world.now,
    fetch: async () =>
      world.status === 200
        ? new Response(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)]), {
            headers: { 'Content-Type': 'audio/mpeg' },
          })
        : Response.json({ error: { message: 'gone' } }, { status: world.status }),
  });
  return { providers, world, database };
}

describe('OpenAI text to speech retirement', () => {
  it('refuses a new OpenAI service and still offers the others', async () => {
    const { providers } = await fixture();
    await expect(providers.add({ preset: 'openai', key: 'sk-1' })).rejects.toMatchObject({
      code: 'invalid-input',
      message: expect.stringContaining('2027-01-06'),
    });
    expect(providers.list()).toEqual([]);
    expect(
      providers
        .presets()
        .filter((preset) => preset.retiresOn !== undefined)
        .map((preset) => preset.id),
    ).toEqual(['openai']);
    expect(await providers.add({ kind: 'asr', preset: 'openai', key: 'sk-1' })).toMatchObject({
      preset: 'openai',
    });
  });

  it('keeps a stored OpenAI service, marks it, and names the retirement only once it is the cause', async () => {
    const { providers, world, database } = await fixture();
    const add = async (baseUrl: string) =>
      (await providers.add({ preset: 'custom', baseUrl, defaultVoice: 'alloy' })).id;
    const legacy = await add(OPENAI);
    database.transaction(
      (db) =>
        db
          .prepare(
            "UPDATE voice_providers SET body = json_set(body, '$.preset', 'openai') WHERE id = ?",
          )
          .run(legacy),
      ['voice'],
    );
    const services = [
      { id: legacy, retires: true },
      { id: await add(OPENAI), retires: true },
      { id: await add(`${OPENAI}/`), retires: true },
      { id: await add('http://127.0.0.1:8880/v1'), retires: false },
      { id: await add('https://api.openai.com.example/v1'), retires: false },
      { id: await add('https://proxy.example/api.openai.com/v1'), retires: false },
    ];
    for (const [url, retires] of [
      [`${OPENAI}/./audio/speech`, true],
      [`${OPENAI}/audio/speech?source=tobs`, true],
      ['https://API.openai.com:443/v1/audio/speech', true],
      [`${OPENAI}/chat/completions`, false],
      ['https://proxy.example/v1/audio/speech?to=api.openai.com', false],
    ] as const) {
      const { id } = await providers.add({
        preset: 'custom',
        key: 'sk-1',
        template: {
          version: 1,
          url,
          method: 'POST',
          auth: { kind: 'bearer' },
          headers: {},
          body: { kind: 'json', value: { input: '{text}', model: 'tts-1' } },
          result: { kind: 'audio' },
        },
      });
      services.push({ id, retires });
    }
    expect(providers.get(legacy).preset).toBe('openai');
    for (const service of services)
      expect(providers.get(service.id).retiresOn).toBe(service.retires ? '2027-01-06' : undefined);

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...services),
        fc.constantFrom(
          '2026-12-29T00:00:00.000Z',
          '2027-01-05T23:59:59.999Z',
          '2027-01-06T00:00:00.000Z',
          '2028-03-01T12:00:00.000Z',
        ),
        fc.constantFrom(200, 400, 401, 403, 404, 410, 429, 500, 503),
        async (service, now, status) => {
          world.now = new Date(now);
          world.status = status;
          const outcome = await providers.synthesize({ providerId: service.id, text: 'hi' }).then(
            () => 'spoken',
            (error: Error) => error.message,
          );
          expect(outcome === 'spoken').toBe(status === 200);
          const caused = service.retires && now >= '2027-01-06' && [400, 404, 410].includes(status);
          expect(outcome.includes(RETIRED)).toBe(caused);
        },
      ),
      { numRuns: 400 },
    );
  });
});
