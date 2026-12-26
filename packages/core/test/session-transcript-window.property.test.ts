import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import {
  TRANSCRIPT_MIN_BYTES,
  summarizeSessionTranscript,
} from '../src/runtime/session-transcript.js';
import type { DshSessionEvent } from '../src/sessions/source.js';

const callId = fc.constantFrom('a', 'b', 'c');
const toolArguments = fc.oneof(
  fc
    .record(
      {
        command: fc.string(),
        path: fc.string({ maxLength: 3_000 }),
        url: fc.webUrl(),
      },
      { requiredKeys: [] },
    )
    .map((value) => JSON.stringify(value)),
  fc.constantFrom('', '{', 'null', '[]'),
);
const step = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      type: fc.constant('tool/call'),
      data: fc.record({
        callId,
        name: fc.constantFrom('bash', 'read', 'fetch', 'throws', 'not a tool'),
        arguments: toolArguments,
      }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant('tool/result'),
      data: fc.record({
        message: fc.record({ toolCallId: callId, isError: fc.boolean() }),
        meta: fc.constantFrom(undefined, { diffs: [{ oldText: 'x', newText: 'y\nz' }] }),
      }),
    }),
  },
  fc.record({
    type: fc.constant('assistant/message'),
    data: fc.record({
      message: fc.record({
        content: fc.record({ type: fc.constant('text'), text: fc.string() }).map((part) => [part]),
      }),
    }),
  }),
  fc.constantFrom({ type: 'turn/start', data: {} }, { type: 'turn/end', data: { reason: 'done' } }),
);

const describeCall = (_sessionId: string, name: string, args: unknown) => {
  if (name === 'throws') throw new Error('no description');
  return { kind: 'execute' as const, detail: `${name} ${JSON.stringify(args)}`.slice(0, 40) };
};

it('pages of any size add up to the whole transcript and describe only the calls they look at', () => {
  fc.assert(
    fc.property(
      fc.array(step, { maxLength: 60, size: 'max' }),
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: TRANSCRIPT_MIN_BYTES, max: TRANSCRIPT_MIN_BYTES * 3 }),
      (steps, limit, maxBytes) => {
        const events = steps.map((event, seq) => ({
          ...event,
          seq,
          time: seq,
        })) as DshSessionEvent[];
        const page = (window: object, describe = describeCall) =>
          summarizeSessionTranscript({ sessionId: 'session', events, describe, window });
        const whole = page({ limit: Infinity, maxBytes: Infinity });
        expect(whole.start).toBe(0);
        const paged: unknown[] = [];
        let before = whole.items.length;
        while (before > 0) {
          const looked = vi.fn(describeCall);
          const { items, start } = page({ before, limit, maxBytes }, looked);
          expect(items.length).toBe(before - start);
          expect(items.length).toBeGreaterThan(0);
          expect(looked.mock.calls.length).toBeLessThanOrEqual(items.length + 1);
          paged.unshift(...items);
          before = start;
        }
        expect(paged).toEqual(whole.items);
        const calls = events.filter(
          ({ type, data }) =>
            type === 'tool/call' && (data as { name: string }).name !== 'not a tool',
        );
        const tools = whole.items.filter((item) => item.kind === 'tool');
        expect(tools.map(({ tool }) => tool)).toEqual(
          calls.map(({ data }) => (data as { name: string }).name),
        );
        for (const [index, tool] of tools.entries()) {
          const { arguments: raw } = calls[index]!.data as { arguments: string };
          const command = raw.startsWith('{"')
            ? (JSON.parse(raw) as { command?: string }).command
            : undefined;
          expect(tool.toolKind).toBe(tool.tool === 'throws' ? 'other' : 'execute');
          if (command !== undefined && command.trim().length > 0)
            expect(tool.command).toContain(command.trim().slice(0, 5));
          else expect(tool.command).toBeUndefined();
        }
      },
    ),
    { numRuns: Number(process.env.TRANSCRIPT_WINDOW_RUNS ?? 200) },
  );
}, 60_000);
