import { afterEach, expect, it, vi } from 'vitest';

import { createCallMedia } from '../src/media/call-supervisor.js';

const harness = vi.hoisted(() => ({ mode: 'success', started: () => undefined as void }));

vi.mock('../src/media/install.js', async (original) => ({
  ...(await original<typeof import('../src/media/install.js')>()),
  verifyLocalVideoAssets: async () => undefined,
  verifyLocalVideoHelper: async () => true,
}));

vi.mock('node:child_process', async (original) => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  return {
    ...(await original<typeof import('node:child_process')>()),
    spawn: (_file: string, args: string[]) => {
      const process = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const launchId = args[3];
      const envelope = (value: object) =>
        stdout.write(JSON.stringify({ ...value, launchId }) + '\n');
      const helper = (value: object) =>
        envelope({ event: 'helper-message', json: JSON.stringify(value) });
      const close = () => {
        envelope({ event: 'tree-closed', version: 1, activeProcesses: 0 });
        process.emit('exit', 0);
        process.emit('close', 0);
      };
      const stdin = new Writable({
        write(chunk, _encoding, done) {
          const request = JSON.parse(String(chunk));
          if (request.op === 'close') queueMicrotask(close);
          else if (request.op === 'offer' && harness.mode !== 'offer-timeout')
            queueMicrotask(() =>
              helper({
                id: request.id,
                ok: true,
                value: {
                  offer: {
                    type: 'offer',
                    sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=private-sentinel\r\n',
                  },
                },
              }),
            );
          done();
        },
      });
      queueMicrotask(() => {
        envelope({ event: 'tree-owned', version: 1, rootPid: 123 });
        stderr.write('private-token-and-path-sentinel');
        if (harness.mode !== 'ready-timeout') helper({ event: 'ready', version: 1 });
        harness.started();
      });
      return Object.assign(process, { stdin, stdout, stderr, pid: 122, kill: close });
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  harness.mode = 'success';
  harness.started = () => undefined;
});

function setup(mode: string, enabled = true) {
  vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', enabled ? '1' : '');
  harness.mode = mode;
  let onStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    onStarted = resolve;
  });
  harness.started = onStarted;
  const events: string[] = [];
  const media = createCallMedia({
    platform: 'win32',
    arch: 'x64',
    onEvent: (event) => events.push(event),
  });
  const abort = new AbortController();
  const opening = media.open({
    callId: 'call-qa',
    signal: abort.signal,
    onPcm: () => undefined,
    onStatus: () => undefined,
  });
  const outcome = opening.then(
    (peer) => ({ peer }),
    () => ({ peer: undefined }),
  );
  return { events, started, abort, outcome };
}

it('reports verification, renderer readiness and offer as distinct safe stages', async () => {
  const h = setup('success');
  const { peer } = await h.outcome;
  expect(peer).toBeDefined();
  await peer?.close();
  const stages = h.events.filter((entry) => entry.includes('phase=call-media-startup'));
  expect(stages.map((entry) => /stage=([^ ]+) event=([^ ]+)/u.exec(entry)?.slice(1))).toEqual([
    ['verify', 'start'],
    ['verify', 'complete'],
    ['profile', 'start'],
    ['profile', 'complete'],
    ['spawn', 'start'],
    ['spawn', 'complete'],
    ['ready', 'start'],
    ['ready', 'complete'],
    ['offer', 'start'],
    ['offer', 'complete'],
  ]);
  expect(h.events.join('\n')).not.toContain('sentinel');
  expect(stages.every((entry) => /durationMs=\d+ stageMs=\d+ aborted=false/u.test(entry))).toBe(
    true,
  );
});

it.each(['ready-timeout', 'offer-timeout'])(
  'identifies %s without exposing helper output',
  async (mode) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = setup(mode);
    await h.started;
    await vi.advanceTimersByTimeAsync(9_000);
    expect((await h.outcome).peer).toBeUndefined();
    expect(h.events.some((entry) => entry.includes(`event=failed reason=${mode}`))).toBe(true);
    expect(h.events.join('\n')).not.toContain('sentinel');
  },
);

it('distinguishes caller cancellation from a ready timeout', async () => {
  const h = setup('ready-timeout');
  await h.started;
  h.abort.abort();
  expect((await h.outcome).peer).toBeUndefined();
  expect(
    h.events.some((entry) =>
      /stage=ready event=failed reason=caller-cancelled .*aborted=true/u.test(entry),
    ),
  ).toBe(true);
});

it('keeps extra startup diagnostics off by default', async () => {
  const h = setup('success', false);
  const { peer } = await h.outcome;
  await peer?.close();
  expect(h.events.some((entry) => entry.includes('phase=call-media-startup'))).toBe(false);
});
