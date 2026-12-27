import fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  cacheMedia,
  clearHostMedia,
  forgetMedia,
  installMediaStore,
  type MediaStore,
} from '@botharness/host-client/media-cache';

const FILES = ['host/a', 'host/b'];
const file = fc.constantFrom(...FILES);
const step = fc.oneof(
  fc.record({ do: fc.constantFrom('open' as const, 'close' as const, 'purge' as const), file }),
  fc.record({ do: fc.constant('go on' as const), which: fc.nat(20) }),
  fc.record({ do: fc.constant('clear' as const) }),
);

it('never brings a deleted photo back, whatever is loading or being saved (#6439)', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(step, { minLength: 1, maxLength: 30 }),
      async (encrypted, steps) => {
        const disk = new Set<string>();
        const purged = new Set<string>();
        const waiting: (() => void)[] = [];
        const pause = () => new Promise<void>((resolve) => waiting.push(resolve));
        const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
        const put = async (key: string) => {
          await pause();
          disk.add(key);
          return `file:///${key}`;
        };
        installMediaStore({
          uri: (key) => (disk.has(key) ? `file:///${key}` : undefined),
          write: put,
          download: put,
          forget: (prefixes) => {
            for (const key of disk)
              if (prefixes.some((prefix) => key.startsWith(prefix))) disk.delete(key);
          },
          remove: (keys) => {
            for (const key of keys) disk.delete(key);
          },
          entries: () => [],
          readSettings: () => undefined,
          writeSettings: () => undefined,
        } satisfies MediaStore);
        const open: { file: string; controller: AbortController; end: Promise<string> }[] = [];
        for (const next of steps) {
          if (next.do === 'open') {
            if (purged.has(next.file)) continue;
            const controller = new AbortController();
            const end = cacheMedia(
              {
                uri: `https://host/${next.file}`,
                headers: {},
                cacheKey: next.file,
                ...(encrypted
                  ? {
                      read: async (signal: AbortSignal) => {
                        await pause();
                        signal.throwIfAborted();
                        return { bytes: new Uint8Array(1), mime: 'image/png' };
                      },
                    }
                  : {}),
              },
              controller.signal,
            ).then(
              () => 'shown',
              (error: Error) => error.message,
            );
            open.push({ file: next.file, controller, end });
          } else if (next.do === 'close')
            open
              .find((item) => item.file === next.file && !item.controller.signal.aborted)
              ?.controller.abort();
          else if (next.do === 'purge') {
            purged.add(next.file);
            forgetMedia([next.file]);
          } else if (next.do === 'go on')
            waiting.splice(next.which % Math.max(1, waiting.length), 1)[0]?.();
          else clearHostMedia('host');
          await tick();
        }
        for (let round = 0; round < 40; round += 1) {
          for (const resume of waiting.splice(0)) resume();
          await tick();
        }
        expect([...disk].filter((key) => purged.has(key))).toEqual([]);
        for (const { file: name, controller, end } of open)
          if (!purged.has(name) && !controller.signal.aborted) expect(await end).toBe('shown');
          else await end;
        installMediaStore(undefined);
      },
    ),
    {
      numRuns: 150,
      examples: [
        [
          false,
          [
            { do: 'open', file: 'host/a' },
            { do: 'purge', file: 'host/a' },
          ],
        ],
      ],
    },
  );
}, 30_000);
