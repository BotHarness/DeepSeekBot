import { randomBytes } from 'node:crypto';
import type { HostCarrier, HostSocket } from '@botharness/host-protocol/carrier';
import { ConnectChannel, CONNECT_CHANNEL_PATH } from '@botharness/host-protocol/noise/channel';
import { noisePublicKey } from '@botharness/host-protocol/noise/xk';
import { expect, it, vi } from 'vitest';
import { createHostClient } from '../src/client';
import { record } from '../src/client-wire';
import { watchLiveRoute } from '../src/resume-probe';
import { FakeHost } from './fake-host';

const lan = 'http://192.168.1.8:48000';
const tailscale = 'https://studio.tail.ts.net';

it('sends no liveness traffic while the live socket is receiving frames', async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const watch = watchLiveRoute({
    socket: { send },
    streams: new Map(),
    timeoutMs: 10_000,
    watchIdle: true,
    lost: vi.fn(),
  });
  try {
    for (let frame = 0; frame < 3; frame++) {
      await vi.advanceTimersByTimeAsync(4_000);
      watch.received();
    }
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    watch.stop();
    vi.useRealTimers();
  }
});

it('keeps the fixed probe deadline on relay and Tailscale routes during an upload', async () => {
  vi.useFakeTimers();
  const lost = vi.fn();
  const start = Date.now();
  const watch = watchLiveRoute({
    socket: {
      send: vi.fn(),
      traffic: () => ({ queued: 8_000_000, written: (Date.now() - start) * 1_000 }),
    },
    streams: new Map(),
    timeoutMs: 10_000,
    watchIdle: false,
    lost,
  });
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lost).not.toHaveBeenCalled();
    watch.check();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(lost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(lost).toHaveBeenCalledWith('timeout');
  } finally {
    watch.stop();
    vi.useRealTimers();
  }
});

it('gives an upload that starts during a probe one more window and no more while nothing moves', async () => {
  vi.useFakeTimers();
  const lost = vi.fn();
  let queued = 0;
  const watch = watchLiveRoute({
    socket: { send: vi.fn(), traffic: () => ({ queued, written: 0 }) },
    streams: new Map(),
    timeoutMs: 10_000,
    watchIdle: true,
    lost,
  });
  try {
    watch.check();
    queued = 8_000_000;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(lost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(lost).toHaveBeenCalledWith('timeout');
  } finally {
    watch.stop();
    vi.useRealTimers();
  }
});

function liveRoutes(host: FakeHost, uplinkMbps?: number) {
  const staticKey = randomBytes(32);
  const hostKey = Buffer.from(noisePublicKey(staticKey)).toString('hex');
  let silent = false;
  let lanAttempts = 0;
  let lanOpenDelayMs = 0;
  let finishUpload: (() => void) | undefined;
  const uploads: string[] = [];
  const tailscaleVerifies: number[] = [];
  const carrier: HostCarrier = {
    ...host.carrier,
    request(url, init) {
      if (url === tailscale + CONNECT_CHANNEL_PATH) {
        expect(init.headers?.['authorization']).toBeUndefined();
        return Promise.resolve({
          status: 200,
          text: async () =>
            JSON.stringify({ host: { id: host.hostId }, encryption: { publicKey: hostKey } }),
        });
      }
      if (url.startsWith(tailscale) && url.endsWith('/botharness/list'))
        tailscaleVerifies.push(Date.now());
      return host.carrier.request(url, init);
    },
    openSocket(url, events, headers) {
      if (!url.startsWith('ws://192.168.1.8:'))
        return host.carrier.openSocket(url, events, headers);
      lanAttempts++;
      expect(headers?.['authorization']).toBeUndefined();
      const peer = new ConnectChannel({
        role: 'responder',
        hostId: host.hostId,
        staticKey,
        ephemeralKey: randomBytes(32),
        hostKey: noisePublicKey(staticKey),
        route: 'lan',
      });
      let mux: HostSocket | undefined;
      const reply = (frame: unknown) => {
        if (silent) return;
        for (const text of peer.send(JSON.stringify(frame)))
          queueMicrotask(() => events.message(text));
      };
      const receive = (wire: string) => {
        if (silent) return;
        const result = peer.receive(wire);
        const answer = result.reply;
        if (answer !== undefined) queueMicrotask(() => events.message(answer));
        if (!result.message) return;
        const frame = record(JSON.parse(result.message));
        const { type, id, path, credit } = frame;
        if (type === 'admit') reply({ type: 'admitted' });
        if (type === 'ping') reply({ type: 'pong' });
        if (type === 'request' && typeof path === 'string') {
          const upload = new URL(lan + path);
          if (upload.pathname.endsWith('/attachment/upload')) {
            const name = upload.searchParams.get('name') ?? '';
            uploads.push(name);
            finishUpload = () =>
              reply({
                type: 'response',
                id,
                status: 200,
                body: Buffer.from(
                  JSON.stringify({ attachment: { name, mime: 'text/plain' } }),
                ).toString('base64'),
              });
            reply({ type: 'ack', credit });
            return;
          }
          if (frame['method'] === 'GET' || path === '/botharness-device/api/computer/video') {
            reply({ type: 'response', id, status: 404, body: 'e30=' });
            reply({ type: 'ack', credit });
            return;
          }
          void host.carrier
            .request(lan + path, {
              method: 'POST',
              headers: { authorization: 'Device ' + host.credential },
              ...(typeof frame['body'] === 'string' ? { body: frame['body'] } : {}),
              signal: new AbortController().signal,
            })
            .then(async (response) =>
              reply({
                type: 'response',
                id,
                status: response.status,
                body: Buffer.from(await response.text()).toString('base64'),
              }),
            );
        }
        if (type === 'open' && typeof path === 'string') {
          mux = host.carrier.openSocket(
            'ws://192.168.1.8:48000' + path,
            {
              open: () => reply({ type: 'opened', id }),
              message: (text) => reply({ type: 'message', id, text }),
              closed: () => reply({ type: 'closed', id }),
            },
            { authorization: 'Device ' + host.credential },
          );
        }
        if (type === 'send' && typeof frame['text'] === 'string') mux?.send(frame['text']);
        if (type === 'close') mux?.close();
        reply({ type: 'ack', credit });
      };
      const uplink: string[] = [];
      let queued = 0;
      let sending: ReturnType<typeof setTimeout> | undefined;
      const transmit = () => {
        const wire = uplink[0];
        if (wire === undefined || sending !== undefined || uplinkMbps === undefined) return;
        sending = setTimeout(
          () => {
            sending = undefined;
            if (silent) return;
            uplink.shift();
            queued -= wire.length;
            receive(wire);
            transmit();
          },
          (wire.length * 8) / (uplinkMbps * 1_000),
        );
      };
      const openTimer =
        silent || lanOpenDelayMs === 0 ? undefined : setTimeout(events.open, lanOpenDelayMs);
      if (!silent && openTimer === undefined) queueMicrotask(events.open);
      return {
        get bufferedAmount() {
          return uplinkMbps === undefined ? undefined : queued;
        },
        send(wire) {
          if (uplinkMbps === undefined) return receive(wire);
          uplink.push(wire);
          queued += wire.length;
          transmit();
        },
        close() {
          clearTimeout(openTimer);
          clearTimeout(sending);
          mux?.close();
          peer.close();
        },
      };
    },
  };
  return {
    carrier,
    encryption: {
      protocol: 'connect-noise-xk-v1' as const,
      hostKey,
      deviceKey: randomBytes(32).toString('hex'),
    },
    dropLan: () => {
      silent = true;
    },
    restoreLan: (openDelayMs = 0) => {
      silent = false;
      lanOpenDelayMs = openDelayMs;
    },
    lanAttempts: () => lanAttempts,
    tailscaleVerifies,
    uploads,
    finishUpload: () => finishUpload?.(),
  };
}

it.each(['idle', 'pending write and Feed refresh'])(
  'restores the live Feed within a second of detecting silent LAN (%s)',
  async (scenario) => {
    const writing = scenario !== 'idle';
    vi.useFakeTimers();
    const host = new FakeHost();
    const { carrier, encryption, dropLan, tailscaleVerifies } = liveRoutes(host);
    host.methods.set('save-example', () => new Promise(() => {}));
    const client = createHostClient({
      hostId: host.hostId,
      credential: host.credential,
      routes: [lan, tailscale],
      encryption,
      carrier,
    });
    const states: {
      connection: ReturnType<typeof client.getSnapshot>['connection'];
      time: number;
    }[] = [];
    const start = Date.now();
    let requestedDuringReconnect = false;
    const unsubscribe = client.subscribe(() => {
      const { connection } = client.getSnapshot();
      states.push({ connection, time: Date.now() - start });
      if (writing && connection.status === 'reconnecting' && !requestedDuringReconnect) {
        requestedDuringReconnect = true;
        void client.call('ping').catch(() => undefined);
      }
    });
    try {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: lan });
      await vi.advanceTimersByTimeAsync(4_900);
      const write = writing
        ? client.call('save-example').catch((error: unknown) => error)
        : undefined;
      await vi.advanceTimersByTimeAsync(0);
      dropLan();
      await vi.advanceTimersByTimeAsync(1_500);
      if (writing) void client.refresh().catch(() => {});
      await vi.advanceTimersByTimeAsync(1_100);
      expect(states.find(({ connection }) => connection.status === 'reconnecting')).toMatchObject({
        connection: { route: lan, cause: 'live-route-lost' },
        time: 6_500,
      });
      expect((tailscaleVerifies[0] ?? Infinity) - start - 6_500).toBeLessThanOrEqual(1_000);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: tailscale });
      const live = vi.fn();
      const stopLive = client.onLive(live);
      host.push('botharness/followRoster', { type: 'changed' });
      expect(live).toHaveBeenCalledWith('roster');
      stopLive();
      if (writing) {
        await vi.advanceTimersByTimeAsync(7_399);
        let settled = false;
        void write?.then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await write).toMatchObject({ reason: 'timeout' });
        expect(host.calls.filter(({ method }) => method === 'save-example')).toHaveLength(1);
      }
    } finally {
      unsubscribe();
      client.stop();
      vi.useRealTimers();
    }
  },
);

it('says the size limit when an older Host cannot take a file over 4 MB', async () => {
  const host = new FakeHost();
  const { carrier, encryption, uploads } = liveRoutes(host);
  const client = createHostClient({
    hostId: host.hostId,
    routes: [lan],
    credential: host.credential,
    carrier,
    encryption,
  });
  try {
    client.start();
    await expect.poll(() => client.getSnapshot().connection.status).toBe('connected');
    await expect(
      client.upload('photo.jpg', new Blob([new Uint8Array(5 * 1024 * 1024)])),
    ).rejects.toMatchObject({ code: 'too-large', details: { limit: 4 * 1024 * 1024 } });
    expect(uploads).toEqual([]);
    expect(client.getSnapshot().connection.status).toBe('connected');
  } finally {
    client.stop();
  }
});

it('keeps an admitted upload on its original route until the response arrives', async () => {
  vi.useFakeTimers();
  const host = new FakeHost();
  const { carrier, encryption, dropLan, restoreLan, uploads, finishUpload } = liveRoutes(host);
  const client = createHostClient({
    hostId: host.hostId,
    credential: host.credential,
    routes: [lan, tailscale],
    encryption,
    carrier,
  });
  try {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: lan });
    const upload = client.upload('report.txt', new Blob(['upload body']));
    const completed = vi.fn();
    void upload.then(completed, completed);
    await vi.advanceTimersByTimeAsync(0);
    expect(uploads).toEqual(['report.txt']);

    dropLan();
    await vi.advanceTimersByTimeAsync(7_500);
    expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: tailscale });
    expect(completed).not.toHaveBeenCalled();
    restoreLan();
    finishUpload();
    await expect(upload).resolves.toMatchObject({ name: 'report.txt' });
    expect(uploads).toEqual(['report.txt']);
    expect(host.uploads).toHaveLength(0);
  } finally {
    client.stop();
    vi.useRealTimers();
  }
});

it('checks higher-priority LAN as soon as the app resumes after a failed periodic check', async () => {
  vi.useFakeTimers();
  const host = new FakeHost();
  const { carrier, encryption, dropLan, restoreLan, lanAttempts } = liveRoutes(host);
  const client = createHostClient({
    hostId: host.hostId,
    credential: host.credential,
    routes: [lan, tailscale],
    encryption,
    carrier,
  });
  try {
    dropLan();
    client.start();
    await vi.advanceTimersByTimeAsync(23_001);
    expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: tailscale });
    expect(lanAttempts()).toBe(2);
    restoreLan();

    client.retryNow('resume');
    await vi.advanceTimersByTimeAsync(1);
    expect(lanAttempts()).toBeGreaterThan(2);
    expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: lan });
  } finally {
    client.stop();
    vi.useRealTimers();
  }
});

it.each([
  { delay: 0, firstRoute: lan, finalRoute: lan, newLanSockets: 2 },
  { delay: 600, firstRoute: tailscale, finalRoute: lan, newLanSockets: 3 },
  { delay: undefined, firstRoute: tailscale, finalRoute: tailscale, newLanSockets: 1 },
])(
  'uses saved route priority after stop and start (LAN open delay: $delay)',
  async ({ delay, firstRoute, finalRoute, newLanSockets }) => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const { carrier, encryption, dropLan, restoreLan, lanAttempts } = liveRoutes(host);
    const client = createHostClient({
      hostId: host.hostId,
      credential: host.credential,
      routes: [lan, tailscale],
      routeOrder: [lan, tailscale],
      encryption,
      carrier,
    });
    try {
      client.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: lan });
      dropLan();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: tailscale });
      const attemptsBeforeRestart = lanAttempts();
      expect(attemptsBeforeRestart).toBe(4);
      if (delay !== undefined) restoreLan(delay);

      client.stop();
      await vi.advanceTimersByTimeAsync(3_000);
      client.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: firstRoute });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: finalRoute });
      expect(lanAttempts() - attemptsBeforeRestart).toBe(newLanSockets);
    } finally {
      client.stop();
      vi.useRealTimers();
    }
  },
);

it('marks the silent LAN unreachable when liveness is lost', async () => {
  vi.useFakeTimers();
  const host = new FakeHost();
  const { carrier, encryption, dropLan } = liveRoutes(host);
  const client = createHostClient({
    hostId: host.hostId,
    credential: host.credential,
    routes: [lan, tailscale],
    encryption,
    carrier,
  });
  const checksAtReconnect = vi.fn();
  const unsubscribe = client.subscribe(() => {
    const { connection, routes } = client.getSnapshot();
    if (connection.status === 'reconnecting') checksAtReconnect(routes);
  });
  try {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().routes?.find(({ url }) => url === lan)?.status).toBe('verified');
    dropLan();
    await vi.advanceTimersByTimeAsync(6_500);
    const failed = { url: lan, status: 'unreachable', reason: 'timeout' };
    expect(checksAtReconnect).toHaveBeenCalledWith(expect.arrayContaining([failed]));
    await vi.advanceTimersByTimeAsync(500);
    expect(client.getSnapshot().routes).toContainEqual(failed);
  } finally {
    unsubscribe();
    client.stop();
    vi.useRealTimers();
  }
});

async function connectOverUplink(uplinkMbps: number) {
  vi.useFakeTimers();
  const host = new FakeHost();
  const lanHost = liveRoutes(host, uplinkMbps);
  const client = createHostClient({
    hostId: host.hostId,
    credential: host.credential,
    routes: [lan, tailscale],
    encryption: lanHost.encryption,
    carrier: lanHost.carrier,
  });
  const connections: ReturnType<typeof client.getSnapshot>['connection'][] = [];
  const unsubscribe = client.subscribe(() => connections.push(client.getSnapshot().connection));
  client.start();
  await vi.advanceTimersByTimeAsync(500);
  expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: lan });
  connections.length = 0;
  return {
    ...lanHost,
    client,
    upload(name: string, megabytes: number) {
      const sent = client.upload(name, new Blob([new Uint8Array(megabytes * 1_000_000)]));
      sent.catch(() => undefined);
      return sent;
    },
    leftLan: () =>
      connections.some(
        (connection) => connection.status !== 'connected' || connection.route !== lan,
      ),
    stop() {
      unsubscribe();
      client.stop();
      vi.useRealTimers();
    },
  };
}

it.each([
  { megabytes: 3, uplinkMbps: 20, waitMs: 4_000 },
  { megabytes: 3, uplinkMbps: 20, waitMs: 4_490 },
  { megabytes: 4, uplinkMbps: 4, waitMs: 10_000 },
])(
  'stays on LAN while a $megabytes MB upload crosses a $uplinkMbps Mbps uplink after $waitMs ms',
  async ({ megabytes, uplinkMbps, waitMs }) => {
    const { upload, uploads, finishUpload, leftLan, stop } = await connectOverUplink(uplinkMbps);
    try {
      await vi.advanceTimersByTimeAsync(waitMs);
      const sent = upload('photo.jpg', megabytes);
      await vi.advanceTimersByTimeAsync((megabytes * 2.68 * 8_000) / uplinkMbps + 1_000);
      expect(uploads).toEqual(['photo.jpg']);
      expect(leftLan()).toBe(false);
      finishUpload();
      await expect(sent).resolves.toMatchObject({ name: 'photo.jpg' });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(leftLan()).toBe(false);
    } finally {
      stop();
    }
  },
);

it('stays on LAN while many uploads follow each other', async () => {
  const { upload, uploads, finishUpload, leftLan, stop } = await connectOverUplink(20);
  try {
    for (let count = 1; count <= 6; count++) {
      const sent = upload(`photo-${count}.jpg`, 3);
      await vi.advanceTimersByTimeAsync(3_600);
      expect(uploads).toHaveLength(count);
      finishUpload();
      await sent;
    }
    expect(leftLan()).toBe(false);
  } finally {
    stop();
  }
});

it.each([1_000, 6_000])(
  'leaves a LAN route that goes silent %i ms into an upload within ten seconds',
  async (silentAfterMs) => {
    const { client, upload, dropLan, leftLan, stop } = await connectOverUplink(8);
    try {
      void upload('photo.jpg', 4);
      await vi.advanceTimersByTimeAsync(silentAfterMs);
      expect(leftLan()).toBe(false);
      dropLan();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.getSnapshot().connection).toEqual({ status: 'connected', route: tailscale });
    } finally {
      stop();
    }
  },
);

it('detects an idle silent LAN route as fast when the socket reports its queue', async () => {
  const { dropLan, leftLan, stop } = await connectOverUplink(20);
  try {
    dropLan();
    await vi.advanceTimersByTimeAsync(5_900);
    expect(leftLan()).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(leftLan()).toBe(true);
  } finally {
    stop();
  }
});
