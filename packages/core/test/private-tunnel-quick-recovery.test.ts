import { afterEach, expect, it, vi } from 'vitest';
import { createPrivateTunnel } from '../src/devices/private-tunnel.js';
import {
  fakeCloudflared,
  memoryCredentials,
  resolveBinary,
  tunnels,
} from './private-tunnel-fixtures.js';

afterEach(() => vi.useRealTimers());

async function quickFixture() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const cloudflared = fakeCloudflared();
  const credentials = memoryCredentials();
  const record = vi.fn();
  const dead = new Set<string>();
  const probe = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    return new Response(url.pathname.split('/').at(-1));
  });
  let attempts = 0;
  const owner = createPrivateTunnel({
    credentials: () => credentials,
    port: () => 1,
    resolveBinary,
    spawn: cloudflared.spawn,
    record,
    fetch: async (input) => {
      const url = new URL(String(input));
      if (dead.has(url.origin)) {
        attempts += 1;
        if (attempts % 2 === 0) throw new DOMException('timed out', 'TimeoutError');
        throw new Error('reset', { cause: { code: 'ECONNRESET' } });
      }
      return probe(input);
    },
  });
  tunnels.push(owner);
  await owner.add({ mode: 'quick' });
  await vi.advanceTimersByTimeAsync(5);
  const first = owner.admission();
  if (!first) throw new Error('initial Quick Tunnel did not verify');
  return { owner, cloudflared, credentials, record, dead, first, probe };
}

it('recovers a verified Quick Tunnel whose live child stays unreachable for 32 probe windows', async () => {
  const { owner, cloudflared, record, dead, first } = await quickFixture();
  vi.setSystemTime(Date.now() + 12 * 60 * 60_000);
  dead.add(first.origin);
  await vi.advanceTimersByTimeAsync(120_000 + 32 * 120_000);
  expect({
    starts: cloudflared.runs.length,
    windows: record.mock.calls.filter(([phase]) => phase === 'unreachable').length,
    state: owner.status().state,
    freshAddress: owner.admission() !== undefined && owner.admission()?.origin !== first.origin,
  }).toEqual({ starts: 2, windows: 3, state: 'connected', freshAddress: true });
  expect(owner.admission()?.token === first.token).toBe(true);
});

it('keeps the address across separate outages and clears the streak on a successful challenge', async () => {
  const { owner, cloudflared, dead, first } = await quickFixture();
  for (let outage = 0; outage < 2; outage++) {
    dead.add(first.origin);
    await vi.advanceTimersByTimeAsync(330_000);
    expect(owner.admission()).toBeUndefined();
    dead.clear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(owner.admission()?.origin).toBe(first.origin);
  }
  expect(cloudflared.runs).toHaveLength(1);
});

it('breaks the transport streak on a response from the wrong host even within a failed window', async () => {
  const { owner, cloudflared, probe } = await quickFixture();
  probe.mockRejectedValue(new Error('reset', { cause: { code: 'ECONNRESET' } }));
  await vi.advanceTimersByTimeAsync(330_000);
  probe.mockResolvedValueOnce(new Response('wrong-challenge'));
  await vi.advanceTimersByTimeAsync(360_000);
  expect(owner.admission()).toBeUndefined();
  expect(cloudflared.runs).toHaveLength(1);
});

it('waits for the retiring child to exit before starting a replacement', async () => {
  const { owner, cloudflared, dead, first } = await quickFixture();
  const retiring = cloudflared.runs[0]!.child;
  const kill = vi.spyOn(retiring, 'kill').mockReturnValue(true);
  dead.add(first.origin);
  await vi.advanceTimersByTimeAsync(450_000);
  expect(kill).toHaveBeenCalledOnce();
  dead.clear();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(owner.admission()).toBeUndefined();
  expect(cloudflared.runs).toHaveLength(1);
  retiring.emit('exit', 0);
  await vi.advanceTimersByTimeAsync(10_005);
  expect(cloudflared.runs).toHaveLength(2);
  expect(owner.status().state).toBe('connected');
});

it('continues checking the existing address when Windows refuses to signal the child', async () => {
  const { owner, cloudflared, dead, first } = await quickFixture();
  const child = cloudflared.runs[0]!.child;
  vi.spyOn(child, 'kill').mockImplementationOnce(() => {
    child.emit('error', Object.assign(new Error('signal refused'), { code: 'EPERM' }));
    return false;
  });
  dead.add(first.origin);
  await vi.advanceTimersByTimeAsync(450_000);
  dead.clear();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(cloudflared.runs).toHaveLength(1);
  expect(owner.admission()?.origin).toBe(first.origin);
});

it('waits for the new child to verify before another transport recovery and ignores retired child events', async () => {
  const { owner, cloudflared, dead, first, record } = await quickFixture();
  const retired = cloudflared.runs[0]!.child;
  dead.add(first.origin);
  dead.add('https://quick-2.trycloudflare.com');
  await vi.advanceTimersByTimeAsync(460_000);
  expect(cloudflared.runs).toHaveLength(2);
  expect(owner.admission()).toBeUndefined();
  const probes = record.mock.calls.filter(([phase]) => phase === 'probe-started').length;
  retired.stderr?.emit('data', 'Registered tunnel connection');
  expect(record.mock.calls.filter(([phase]) => phase === 'probe-started')).toHaveLength(probes);
  retired.emit('error', Object.assign(new Error('stale'), { code: 'ENOENT' }));
  retired.emit('exit', 1);
  expect(owner.status().state).toBe('starting');
  await vi.advanceTimersByTimeAsync(65 * 60_000);
  expect(cloudflared.runs).toHaveLength(2);
  expect(owner.status()).toMatchObject({ state: 'error', issue: 'tunnel-unreachable' });
  expect(owner.admission()).toBeUndefined();
  dead.clear();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(owner.status()).toMatchObject({ state: 'connected', addressChanged: true });
});

it.each(['stop', 'remove', 'close'] as const)(
  'cancels a pending replacement on %s',
  async (action) => {
    const { owner, cloudflared, dead, first } = await quickFixture();
    dead.add(first.origin);
    await vi.advanceTimersByTimeAsync(450_000);
    expect(owner.status()).toMatchObject({ state: 'error', issue: 'cloudflared-exited' });
    if (action === 'close') await owner.close();
    else expect(await owner[action]('quick')).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(65 * 60_000);
    expect(cloudflared.runs).toHaveLength(1);
    expect(owner.admission()).toBeUndefined();
  },
);

it('preserves the listener, admission token and independently configured ingress while updating the Quick address revision', async () => {
  const { owner, dead, first } = await quickFixture();
  await owner.add({ mode: 'ingress', origin: 'https://custom.example.test' });
  await vi.advanceTimersByTimeAsync(1);
  const [quick, custom] = owner.statuses();
  expect(custom?.state).toBe('connected');
  dead.add(first.origin);
  await vi.advanceTimersByTimeAsync(461_000);
  const [updated, sibling] = owner.statuses();
  expect(sibling).toEqual(custom);
  expect(updated).toMatchObject({
    enabled: true,
    originPort: quick?.originPort,
    addressChanged: true,
  });
  expect(updated?.revision).not.toBe(quick?.revision);
  expect(await owner.stop('quick', quick!.revision)).toEqual({
    ok: false,
    code: 'private-route-changed',
  });
  expect(owner.admissions().find(({ id }) => id === 'quick')?.token === first.token).toBe(true);
});
