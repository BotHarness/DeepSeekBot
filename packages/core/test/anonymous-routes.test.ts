import { describe, expect, it, vi } from 'vitest';
import { admitAnonymousRoutes, ANONYMOUS_ROUTES } from '../src/runtime/anonymous-routes.js';

type Group = keyof typeof ANONYMOUS_ROUTES;
type Admit = (
  request: { method: string; url: URL; transport: 'http' | 'upgrade' },
  policy: string,
) => { kind: 'allow' } | undefined;

function admission(group: Group) {
  const on = vi.fn();
  admitAnonymousRoutes({ on }, group);
  const [event, listener, options] = on.mock.calls[0] as [string, Admit, unknown];
  const allows = (
    method: string,
    path: string,
    { transport = 'http' as 'http' | 'upgrade', policy = 'anonymous' } = {},
  ) => listener({ method, url: new URL(`http://host${path}`), transport }, policy) !== undefined;
  return { event, options, allows };
}

const upgrade = { transport: 'upgrade' as const };

describe('anonymous routes on Hosts that check every request first (DSH 0.3)', () => {
  it('decides before the Host source check', () => {
    const { event, options } = admission('phone');
    expect(event).toBe('webserver/authorize');
    expect(options).toEqual({ prepend: true });
  });

  it.each<[Group, string, string]>([
    ['phone', 'GET', '/botharness-device/channel'],
    ['phone', 'POST', '/botharness-device/pair'],
    ['phone', 'OPTIONS', '/botharness-device/pair'],
    ['phone', 'POST', '/botharness-device/connect/offer'],
    ['phone', 'POST', '/botharness-device/bots/v1/handshake'],
    ['phone', 'POST', '/botharness-device/push/register'],
    ['phone', 'POST', '/botharness-device/activity/stop'],
    ['phone', 'GET', '/botharness-device/team'],
    ['phone', 'GET', '/botharness-device/team/assets/index.js'],
    ['phone', 'POST', '/botharness-device/api/botharness/channels?x=1'],
    ['signIn', 'GET', '/botharness/connectors/oauth/callback?state=1&code=2'],
    ['signIn', 'GET', '/botharness-device/connectors/oauth/callback?state=1'],
    ['extension', 'POST', '/botharness-browser/extension/pair'],
    ['extension', 'OPTIONS', '/botharness-browser/profile/poll'],
  ])('%s allows %s %s', (group, method, path) => {
    expect(admission(group).allows(method, path)).toBe(true);
  });

  it.each([
    '/botharness-device/channel',
    '/botharness-device/api/remote.mux',
    '/botharness-device/api/computer/webrtc/signaling',
    '/botharness-device/api/browser/webrtc/signaling',
  ])('allows the phone stream %s', (path) => {
    expect(admission('phone').allows('GET', path, upgrade)).toBe(true);
  });

  it.each([
    ['another Host route', 'GET', '/'],
    ['a Host API', 'POST', '/api/session/list'],
    ['another Tobs route', 'POST', '/api/botharness/devices'],
    ['the bare gateway prefix', 'GET', '/botharness-device'],
    ['an unknown gateway route', 'GET', '/botharness-device/unknown'],
    ['a child of an exact route', 'POST', '/botharness-device/pair/more'],
    ['a longer name', 'POST', '/botharness-device/pairing'],
    ['a longer prefix', 'POST', '/botharness-devices/pair'],
    ['a nested copy', 'POST', '/x/botharness-device/pair'],
    ['another case', 'POST', '/BotHarness-Device/pair'],
    ['a trailing slash', 'POST', '/botharness-device/pair/'],
    ['a wrong method', 'GET', '/botharness-device/pair'],
    ['a wrong API method', 'DELETE', '/botharness-device/api/session/list'],
    ['a parent step', 'POST', '/botharness-device/api/../../api/session/list'],
    ['an encoded parent step', 'POST', '/botharness-device/api/%2e%2e/%2E%2e/api/session/list'],
    ['an encoded slash', 'POST', '/botharness-device/api/..%2f..%2Fapi/session/list'],
    ['an encoded backslash', 'POST', '/botharness-device/api/..%5C..%5capi/session/list'],
    ['a double slash', 'POST', '/botharness-device/api//session/list'],
    ['a leading double slash', 'POST', '//botharness-device/api/session/list'],
    ['a sign-in callback from the phone list', 'GET', '/botharness/connectors/oauth/callback'],
  ])('leaves %s to the Host', (_name, method, path) => {
    expect(admission('phone').allows(method, path)).toBe(false);
  });

  it('does not accept a stream on an HTTP-only route', () => {
    const { allows } = admission('phone');
    expect(allows('GET', '/botharness-device/api/botharness/channels', upgrade)).toBe(false);
    expect(allows('POST', '/botharness-device/pair', upgrade)).toBe(false);
  });

  it('accepts sign-in callbacks only as GET and extension calls only by name', () => {
    expect(admission('signIn').allows('POST', '/botharness/connectors/oauth/callback')).toBe(false);
    const { allows } = admission('extension');
    expect(allows('GET', '/botharness-browser/extension/pair')).toBe(false);
    expect(allows('POST', '/botharness-browser/extension/forget')).toBe(false);
    expect(allows('POST', '/botharness-browser/profile/share')).toBe(false);
  });

  it.each(['required', 'deny'])('never allows a route the Host marks %s', (policy) => {
    expect(admission('phone').allows('POST', '/botharness-device/pair', { policy })).toBe(false);
  });
});
