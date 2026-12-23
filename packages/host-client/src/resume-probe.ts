import type { SocketTraffic } from '@botharness/host-protocol/carrier';
import type { MuxClientFrame, MuxServerFrame } from '@botharness/host-protocol/wire';
import { id, record } from './client-wire';

const LIVE_IDLE_MS = 5_000;
const LIVE_PROBE_MS = 1_500;
const SEND_BUFFER_DRAIN_MS = 5_000;
const UPLOAD_BYTES = 32 * 1024;

type ProbeResult = 'healthy' | 'timeout' | 'dropped';

export interface LiveSocket {
  send(frame: MuxClientFrame): void;
  traffic?(): SocketTraffic | undefined;
}

const uploading = (traffic: SocketTraffic | undefined): boolean =>
  traffic !== undefined && traffic.queued >= UPLOAD_BYTES;

function openProbe(
  socket: LiveSocket,
  streams: Map<string, { item(value: unknown): void; end(frame: MuxServerFrame): void }>,
  timeoutMs: number,
  finished: (result: ProbeResult) => void,
): () => void {
  const streamId = id();
  let pending = true;
  const cancel = () => {
    if (!pending) return false;
    pending = false;
    streams.delete(streamId);
    clearTimeout(timer);
    try {
      socket.send({ type: 'cancel', streamId });
    } catch {}
    return true;
  };
  const complete = (result: ProbeResult) => {
    if (cancel()) finished(result);
  };
  let last = socket.traffic?.();
  const expire = () => {
    const now = socket.traffic?.();
    if (now === undefined || last === undefined) return complete('timeout');
    const progressed = now.written - last.written >= UPLOAD_BYTES;
    const justStarted = uploading(now) && !uploading(last);
    last = now;
    if (!progressed && !justStarted) return complete('timeout');
    timer = setTimeout(expire, uploading(now) ? timeoutMs : SEND_BUFFER_DRAIN_MS);
  };
  let timer = setTimeout(expire, timeoutMs);
  streams.set(streamId, {
    item: (value) => {
      if (record(value)['type'] === 'baseline') complete('healthy');
    },
    end: () => complete('dropped'),
  });
  try {
    socket.send({
      type: 'open',
      streamId,
      endpoint: 'botharness/followRoster',
      payload: { args: {} },
    });
  } catch {
    queueMicrotask(() => complete('dropped'));
  }
  return cancel;
}

export function watchLiveRoute(options: {
  socket: LiveSocket;
  streams: Parameters<typeof openProbe>[1];
  timeoutMs: number;
  watchIdle: boolean;
  lost(reason: Exclude<ProbeResult, 'healthy'>): void;
}) {
  const socket: LiveSocket = options.watchIdle
    ? options.socket
    : { send: (frame) => options.socket.send(frame) };
  let lastFrameAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  let afterCheck: (() => void) | undefined;
  const check = (healthy?: () => void): void => {
    afterCheck = healthy ?? afterCheck;
    if (cancel !== undefined) return;
    clearTimeout(timer);
    cancel = openProbe(
      socket,
      options.streams,
      Math.min(options.timeoutMs, LIVE_PROBE_MS),
      (result) => {
        cancel = undefined;
        const verified = afterCheck;
        afterCheck = undefined;
        if (result !== 'healthy') return options.lost(result);
        schedule();
        verified?.();
      },
    );
  };
  const schedule = (): void => {
    if (!options.watchIdle) return;
    timer = setTimeout(
      () => {
        if (Date.now() - lastFrameAt >= LIVE_IDLE_MS) check();
        else schedule();
      },
      Math.max(0, lastFrameAt + LIVE_IDLE_MS - Date.now()),
    );
  };
  schedule();
  return {
    check,
    uploading: () => uploading(socket.traffic?.()),
    received() {
      if (options.watchIdle) lastFrameAt = Date.now();
    },
    stop() {
      clearTimeout(timer);
      cancel?.();
    },
  };
}
