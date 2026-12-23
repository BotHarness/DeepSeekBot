import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  available: true,
  listener: undefined as ((value: { id: string; type: string; text: string }) => void) | undefined,
  open: vi.fn(),
  send: vi.fn(),
  close: vi.fn(),
  queued: undefined as ((id: string) => number) | undefined,
  remove: vi.fn(),
}));
vi.mock('expo', () => ({
  requireOptionalNativeModule: () =>
    state.available
      ? {
          open: state.open,
          send: state.send,
          close: state.close,
          ...(state.queued === undefined ? {} : { queued: state.queued }),
          addListener: (_name: string, listener: typeof state.listener) => {
            state.listener = listener;
            return { remove: state.remove };
          },
        }
      : null,
}));
import { openLanSocket } from '../src/host/native-lan-socket';
it('keeps Android cleartext exceptions limited to the four exact native transport domains', () => {
  const plugin = readFileSync(new URL('../with-lan-channel.js', import.meta.url), 'utf8');
  const domains = [...plugin.matchAll(/<domain(?:\s[^>]*)?>[^<]+<\/domain>/gu)].map(
    ([domain]) => domain,
  );
  expect(domains).toEqual([
    '<domain includeSubdomains="false">encrypted-lan.invalid</domain>',
    '<domain includeSubdomains="false">localhost</domain>',
    '<domain includeSubdomains="false">127.0.0.1</domain>',
    '<domain includeSubdomains="false">10.0.2.2</domain>',
  ]);
  expect(plugin).toContain('<base-config cleartextTrafficPermitted="false" />');
});
afterEach(() => {
  vi.clearAllMocks();
  state.available = true;
  state.queued = undefined;
});
it('reports the bytes the native socket still holds, or nothing on a build that cannot tell', () => {
  const events = { open: vi.fn(), message: vi.fn(), closed: vi.fn() };
  const url = 'ws://192.168.1.20:39101/botharness-device/channel';
  const older = openLanSocket(url, events);
  expect(older.bufferedAmount).toBeUndefined();
  state.queued = vi.fn(() => 65_000);
  const socket = openLanSocket(url, events);
  expect(socket.bufferedAmount).toBe(65_000);
  expect(state.queued).toHaveBeenCalledWith(state.open.mock.calls[1]![0]);
  older.close();
  socket.close();
});
it('keeps each native channel scoped and removes its event subscription on close', async () => {
  const events = { open: vi.fn(), message: vi.fn(), closed: vi.fn() };
  const socket = openLanSocket('ws://192.168.1.20:39101/botharness-device/channel', events);
  await Promise.resolve();
  const id = state.open.mock.calls[0]![0] as string;
  expect(state.open).toHaveBeenCalledWith(id, '192.168.1.20', 39101);
  state.listener!({ id: 'other', type: 'message', text: 'ignored' });
  expect(events.message).not.toHaveBeenCalled();
  state.listener!({ id, type: 'open', text: '' });
  expect(events.open).toHaveBeenCalledOnce();
  socket.send('h00');
  expect(state.send).toHaveBeenCalledWith(id, 'h00');
  socket.close();
  socket.close();
  expect(state.remove).toHaveBeenCalledOnce();
  expect(state.close).toHaveBeenCalledOnce();
});
it('delivers an open event the native module sends during open only after the socket is returned', async () => {
  state.open.mockImplementationOnce((id: string) =>
    state.listener!({ id, type: 'open', text: '' }),
  );
  let socket: ReturnType<typeof openLanSocket> | undefined;
  const events = {
    open: vi.fn(() => socket!.send('h00')),
    message: vi.fn(),
    closed: vi.fn(),
  };
  socket = openLanSocket('ws://192.168.1.20:39101/botharness-device/channel', events);
  expect(events.open).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(events.open).toHaveBeenCalledOnce();
  expect(state.send).toHaveBeenCalledWith(state.open.mock.calls[0]![0], 'h00');
});
it('refuses public addresses, other paths and stale native builds', () => {
  const events = { open: vi.fn(), message: vi.fn(), closed: vi.fn() };
  for (const url of [
    'ws://8.8.8.8:90/botharness-device/channel',
    'ws://192.168.1.1:90/api',
    'ws://192.168.1.1:90/botharness-device/channel?token=x',
  ])
    expect(() => openLanSocket(url, events)).toThrow('lan-route-invalid');
  state.available = false;
  expect(() => openLanSocket('ws://192.168.1.20:39101/botharness-device/channel', events)).toThrow(
    'lan-build-required',
  );
  expect(state.open).not.toHaveBeenCalled();
});
