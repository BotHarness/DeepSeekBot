import { it, vi } from 'vitest';
import { createHostRequests } from '@botharness/host-client/client-requests';
import {
  readChannelChanges,
  readChannelJournal,
  readChannelTimeline,
  wireMessage,
} from '@botharness/host-client/channel-messages';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { heavyChannel, type ChatProfile } from './channel-sync-fixtures.js';
import { relayPhoneFixture } from './relay-load-fixture.js';

const mapping = vi.hoisted((): { relay: string } => ({ relay: '' }));
vi.mock('ws', async (original) => {
  const actual = await original<typeof import('ws')>();
  return {
    ...actual,
    WebSocket: class extends actual.WebSocket {
      constructor(url: string | URL, options?: import('ws').ClientOptions) {
        super(String(url).replace('wss://relay.example.com', mapping.relay), options);
      }
    },
  };
});

const probe = process.env.BOTHARNESS_RELAY_PROBE;
const COUNT = Number(process.env.PROBE_COUNT ?? 400);
const MAX_CHANGE_PAGES = 20;

it.runIf(probe)(
  'benchmarks chat sync RPCs over the private relay',
  async () => {
    let scene: Awaited<ReturnType<typeof heavyChannel>> | undefined;
    let hostMs = 0;
    let bytes = 0;
    let largest = 0;
    const realFetch = globalThis.fetch;
    const fixture = await relayPhoneFixture({
      ...(process.env.BOTHARNESS_TEST_GO_RELAY
        ? { binary: process.env.BOTHARNESS_TEST_GO_RELAY }
        : {}),
      phoneLink: {
        bytesPerSecond: Number(process.env.PHONE_BPS ?? 300_000),
        latencyMs: Number(process.env.PHONE_LATENCY ?? 60),
      },
      mapRelay: (url) => (mapping.relay = url),
      stubFetch: (map) =>
        vi.stubGlobal('fetch', (url: string, init: RequestInit) => realFetch(map(url), init)),
      handler: (request, body, response) => {
        const call = JSON.parse(body) as {
          rpcId: string;
          payload: { args: Record<string, unknown> };
        };
        const method = request.url?.split('/').at(-1);
        const args = call.payload.args as {
          sinceSeq: number;
          epoch?: string;
          through: number;
          before?: number;
          limit?: number;
        };
        const started = performance.now();
        const { channels, channelId } = scene!;
        const value =
          method === 'channelChanges'
            ? channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, {
                sinceSeq: args.sinceSeq,
                epoch: args.epoch,
              })
            : method === 'channelJournalPage'
              ? channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, {
                  through: args.through,
                  before: args.before,
                  limit: args.limit,
                })
              : method === 'channelTimeline'
                ? {
                    page: channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
                      ...(args as object),
                    }),
                    revision: channels.revision(channelId),
                  }
                : {};
        hostMs += performance.now() - started;
        const text = JSON.stringify({
          type: 'server-response',
          rpcId: call.rpcId,
          result: { ok: true, value },
        });
        bytes += Buffer.byteLength(text);
        largest = Math.max(largest, Buffer.byteLength(text));
        response.setHeader('content-type', 'application/json');
        response.end(text);
      },
    });
    const rows: string[] = [];
    const profiles = (process.env.PROBE_PROFILES ?? 'dm-mixed,group-bots-zh').split(',');
    try {
      for (const profile of profiles as ChatProfile[]) {
        scene = await heavyChannel(profile, COUNT);
        const { channelId, start } = scene;
        const through = scene.channels.revision(channelId);
        const anchor = `m-${String(Math.floor(COUNT / 2)).padStart(6, '0')}`;
        const journeys: Record<
          string,
          (host: Parameters<typeof readChannelChanges>[0]) => Promise<number>
        > = {
          'channelChanges catch-up': async (host) => {
            let cursor = start;
            let shown = 0;
            for (let page = 0; page < MAX_CHANGE_PAGES; page += 1) {
              const pulled = await readChannelChanges(host, channelId, cursor, wireMessage);
              if (pulled.reset) break;
              mark();
              shown += pulled.upserts.length;
              cursor = pulled.cursor;
              if (!pulled.hasMore) return shown;
            }
            throw new Error(`catch-up incomplete after ${shown} messages`);
          },
          ...Object.fromEntries(
            [50, 100].map((limit) => [
              `channelJournalPage ${limit} → start`,
              async (host: Parameters<typeof readChannelChanges>[0]) => {
                let before: number | undefined;
                let shown = 0;
                for (;;) {
                  const page = await readChannelJournal(
                    host,
                    channelId,
                    { through, limit, ...(before === undefined ? {} : { before }) },
                    wireMessage,
                  );
                  mark();
                  shown += page.entries.length;
                  if (!page.hasOlder || page.entries.length === 0) return shown;
                  before = page.entries[0]!.revision;
                }
              },
            ]),
          ),
          'channelTimeline around → start': async (host) => {
            let { page } = await readChannelTimeline(
              host,
              channelId,
              { direction: 'around', around: anchor },
              wireMessage,
            );
            mark();
            let shown = page.entries.length;
            while (page.hasOlder && page.olderCursor !== null) {
              ({ page } = await readChannelTimeline(
                host,
                channelId,
                { direction: 'older', cursor: page.olderCursor, limit: 200 },
                wireMessage,
              ));
              shown += page.entries.length;
            }
            return shown;
          },
        };
        let first = 0;
        let started = 0;
        const mark = () => {
          if (first === 0) first = performance.now() - started;
        };
        for (const [journey, run] of Object.entries(journeys)) {
          const carrier = fixture.dial();
          const requests = createHostRequests(
            { routes: [fixture.origin], credential: 'probe', carrier },
            carrier,
            {},
            { 'content-type': 'application/json' },
            10_000,
            { route: fixture.origin },
          );
          await requests.call('ping', {}).catch(() => {});
          hostMs = 0;
          bytes = 0;
          largest = 0;
          first = 0;
          started = performance.now();
          let shown = 0;
          let outcome = 'ok';
          try {
            shown = await run(requests.host);
          } catch (error) {
            const failure = error as Error & { code?: string; reason?: string };
            outcome = `FAILED: ${failure.code ?? ''} ${failure.message}`.trim();
          }
          const total = performance.now() - started;
          rows.push(
            `| ${profile} | ${journey} | ${first === 0 ? '—' : Math.round(first)} | ${Math.round(total)} | ${(largest / 1024).toFixed(0)} | ${(bytes / 1024).toFixed(0)} | ${Math.round(hostMs)} | ${shown} | ${outcome} |`,
          );
          carrier.close?.();
        }
      }
      process.stdout.write(
        [
          `${process.env.PROBE_LABEL ?? 'chat sync'}, ${COUNT} messages`,
          '| profile | journey | first content ms | total ms | largest answer KiB | KiB moved | Host ms | messages | outcome |',
          '|---|---|---|---|---|---|---|---|---|',
          ...rows,
        ].join('\n') + '\n',
      );
    } finally {
      await fixture.close();
      vi.unstubAllGlobals();
    }
  },
  600_000,
);
