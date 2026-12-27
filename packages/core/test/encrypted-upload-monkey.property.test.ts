import { randomBytes } from 'node:crypto';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { MB, phone, uploadPath } from './encrypted-upload-fixture.js';

type Behaviour = 'read' | 'stall' | 'refuse';

const step = fc.oneof(
  fc.record({
    do: fc.constant('upload' as const),
    extra: fc.integer({ min: 1, max: 2 * MB }),
    host: fc.constantFrom<Behaviour>('read', 'stall', 'refuse'),
  }),
  fc.record({ do: fc.constantFrom('cancel' as const, 'resume' as const), which: fc.nat(2) }),
  fc.record({ do: fc.constant('ask' as const) }),
  fc.record({ do: fc.constant('wait' as const), ms: fc.integer({ min: 0, max: 60 }) }),
);

const STALLED_SIZE = 16 * MB;
const ANSWER_WITHIN_MS = 5000;

const STALL_THEN_ASK = [
  { do: 'upload' as const, extra: 1, host: 'stall' as const },
  { do: 'wait' as const, ms: 1500 },
  { do: 'ask' as const },
  { do: 'cancel' as const, which: 0 },
];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('keeps every upload whole and the connection answering, whatever order things happen in', async () => {
  const bytes = randomBytes(STALLED_SIZE);
  const behaviours = new Map<string, Behaviour>();
  const resumes = new Map<string, () => void>();
  let nextName = 0;
  const host = await phone({
    hostStep: async (request, response) => {
      const name = new URL(request.url!, 'http://host').searchParams.get('name') ?? '';
      const behaviour = behaviours.get(name);
      if (behaviour === 'refuse') {
        response.statusCode = 413;
        response.end('{"error":{"code":"too-large"}}');
        return true;
      }
      if (behaviour === 'stall')
        await new Promise<void>((resolve) => {
          resumes.set(name, resolve);
          request.on('error', () => resolve());
        });
      return false;
    },
  });
  const ask = async () => {
    const late = AbortSignal.timeout(ANSWER_WITHIN_MS);
    const path = '/botharness-device/api/botharness/list';
    expect((await host.send(new Blob(['small']), path, late)).status).toBe(200);
  };

  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
      const uploads: {
        name: string;
        size: number;
        host: Behaviour;
        cancelled: boolean;
        controller: AbortController;
        end: Promise<number | 'cancelled'>;
      }[] = [];
      for (const next of steps) {
        if (next.do === 'upload' && uploads.length < 3) {
          const name = `u${nextName++}`;
          const size = next.host === 'stall' ? STALLED_SIZE : 4 * MB + next.extra;
          const controller = new AbortController();
          behaviours.set(name, next.host);
          uploads.push({
            name,
            size,
            host: next.host,
            cancelled: false,
            controller,
            end: host
              .send(
                new Blob([bytes.subarray(0, size)]),
                `${uploadPath}?name=${name}`,
                controller.signal,
              )
              .then(
                (answer) => answer.status,
                (error: Error) => {
                  if (!error.message.includes('request-cancelled')) throw error;
                  return 'cancelled' as const;
                },
              ),
          });
        } else if (next.do === 'cancel') {
          const upload = uploads[next.which];
          if (upload) upload.cancelled = true;
          upload?.controller.abort();
        } else if (next.do === 'resume') {
          const upload = uploads[next.which];
          if (upload) resumes.get(upload.name)?.();
        } else if (next.do === 'ask') await ask();
        else if (next.do === 'wait') await pause(next.ms);
      }
      await ask();
      for (const upload of uploads)
        if (upload.host === 'stall') behaviours.set(upload.name, 'read');
      for (const upload of uploads) {
        const waiting = setInterval(() => resumes.get(upload.name)?.(), 5);
        const end = await upload.end.finally(() => clearInterval(waiting));
        if (end === 'cancelled') expect(upload.cancelled).toBe(true);
        else if (upload.cancelled) expect([200, 413]).toContain(end);
        else expect(end).toBe(upload.host === 'refuse' ? 413 : 200);
        const stored = host.received.find((item) => item.url.endsWith(`name=${upload.name}`));
        if (end === 200) expect(stored?.complete).toBe(true);
        if (stored?.complete) expect(stored.body.equals(bytes.subarray(0, upload.size))).toBe(true);
      }
      await ask();
      host.received.length = 0;
    }),
    { numRuns: 10, examples: [[STALL_THEN_ASK]] },
  );
}, 60_000);
