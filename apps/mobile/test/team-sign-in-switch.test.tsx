// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => ({ platform: 'web', fontScale: 1 }));
vi.mock('react-native', async () => {
  const shim = await import('./react-native-shim');
  return {
    ...shim,
    Platform: {
      ...shim.Platform,
      get OS() {
        return viewport.platform;
      },
    },
    useWindowDimensions: () => ({ ...shim.useWindowDimensions(), fontScale: viewport.fontScale }),
  };
});
vi.mock('react-native-keyboard-controller', async () => import('./keyboard-controller-shim'));
vi.mock('react-native-reanimated', () => import('./reanimated-shim'));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('expo-haptics', () => import('./expo-haptics-shim'));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (callback: () => void) => callback() }));
vi.mock('react-native-svg', () => ({ default: () => null, Path: () => null, Circle: () => null }));
vi.mock('react-native-gesture-handler', () => import('./gesture-handler-shim'));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('expo-constants', () => ({ default: { deviceName: 'Test phone' } }));
const router = vi.hoisted(() => ({ dismissTo: vi.fn() }));
const params = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock('expo-router', () => ({
  useRouter: () => router,
  useLocalSearchParams: () => params.value,
}));
const bob = vi.hoisted(() => ({
  hostId: 'h',
  hostName: 'Studio',
  routes: ['https://h.tailnet.ts.net'],
  deviceId: 'device-bob',
  credential: 'member.bob',
  member: {
    humanId: 'bob',
    displayName: 'Bob',
    username: 'bob',
    fingerprint: 'a'.repeat(64),
    mustChangePassword: false,
  },
}));
const session = vi.hoisted(() => ({
  getState: () => ({ hosts: [bob] }),
  pairMember: vi.fn(async (_host: unknown, options?: { confirmedIdentitySwitch?: boolean }) =>
    options?.confirmedIdentitySwitch
      ? { ok: true as const, value: bob }
      : { ok: false as const, code: 'identity-switch-required' as const },
  ),
}));
vi.mock('../src/host/host-session', () => ({ hostSession: session }));
vi.mock('../src/host/native-carrier', () => ({ nativeCarrier: () => ({}) }));
const revokePairing = vi.hoisted(() => vi.fn(async () => 'revoked' as const));
vi.mock('@botharness/host-client/pairing', () => ({ revokePairing }));
const dialog = vi.hoisted(() => vi.fn());
const signInTeamDevice = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => ({ ok: true, value: bob })),
);
vi.mock('../src/ui/primitives/app-dialog', () => ({ showAppDialog: dialog }));
vi.mock('@botharness/host-client/team-client', async () => ({
  parseTeamInvitation: (await import('@botharness/host-protocol/team-invitation'))
    .parseTeamInvitation,
  signInAgainInvitation: (host: typeof bob) => ({
    host: { id: host.hostId, name: host.hostName, fingerprint: host.member.fingerprint },
    username: host.member.username,
  }),
  signInTeamDevice: signInTeamDevice,
  changeTeamDevicePassword: vi.fn(),
}));
const addressInvitation = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => ({
    ok: true as const,
    value: {
      v: 1,
      host: { id: 'other-host', name: 'Studio', fingerprint: 'b'.repeat(64) },
      routes: ['https://studio.example'],
      username: 'dana',
      expiresAt: '2099-01-01T00:00:00Z',
    },
  })),
);
vi.mock('@botharness/host-client/team-sign-in', () => ({ addressInvitation }));
const landing = vi.hoisted(() => ({ filter: vi.fn(), closePage: vi.fn(() => true) }));
vi.mock('../src/host/native-conversation-filter', () => ({
  conversationFilter: { set: landing.filter },
}));
vi.mock('../src/ui/shell/workspace-paging', () => ({
  closeWorkspacePageWhenShown: landing.closePage,
}));
const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async (_text: string) => true) }));
vi.mock('expo-clipboard', () => clipboard);
import TeamSignInScreen from '../app/pair/team';
import { computerEnvironmentKey } from '../src/host/conversation-environments';
import { t } from '../src/ui/strings';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function inviteCode(fingerprint = bob.member.fingerprint) {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      host: { id: bob.hostId, name: bob.hostName, fingerprint },
      routes: bob.routes,
      username: bob.member.username,
      expiresAt: '2099-01-01T00:00:00Z',
    }),
  ).toString('base64url');
}

const validLink = { i: inviteCode() };
params.value = validLink;

function press(element: HTMLElement, id: string) {
  return act(async () =>
    element.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click(),
  );
}

async function type(element: HTMLElement, id: string, value: string) {
  const input = element.querySelector<HTMLTextAreaElement>(`[data-testid="${id}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function signIn(element: HTMLElement) {
  await type(element, 'team-password', 'one-time-password');
  await press(element, 'team-sign-in');
}

it('confirms an account switch in the sheet instead of over it, then closes the sheet once', async () => {
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    await press(element, 'team-fingerprint-matches');
    await signIn(element);
    expect(dialog).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[data-testid="team-switch-confirm"]')!.click(),
    );
    expect(session.pairMember).toHaveBeenLastCalledWith(bob, { confirmedIdentitySwitch: true });
    expect(router.dismissTo).toHaveBeenCalledOnce();
    expect(revokePairing).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    element.remove();
  }
});

it('revokes the new sign-in when the account switch is cancelled', async () => {
  router.dismissTo.mockClear();
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    await press(element, 'team-fingerprint-matches');
    await signIn(element);
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[data-testid="team-switch-cancel"]')!.click(),
    );
    expect(revokePairing).toHaveBeenCalledWith({ host: bob, carrier: {} });
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(element.querySelector('[data-testid="team-invitation-link"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    element.remove();
  }
});

it('signs the same member in again from a saved Host without an invitation or a switch prompt', async () => {
  router.dismissTo.mockClear();
  session.pairMember.mockImplementationOnce(async () => ({ ok: true as const, value: bob }));
  params.value = { host: 'h' };
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    expect(element.querySelector('[data-testid="team-invitation-link"]')).toBeNull();
    expect(element.textContent).toContain('bob');
    await signIn(element);
    expect(element.querySelector('[data-testid="team-switch-confirm"]')).toBeNull();
    expect(router.dismissTo).toHaveBeenCalledOnce();
    expect(landing.filter).toHaveBeenCalledWith(computerEnvironmentKey('h'));
    expect(landing.closePage).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    element.remove();
    params.value = validLink;
  }
});

it('switches to another member account on a saved Host by username, behind the switch prompt', async () => {
  router.dismissTo.mockClear();
  signInTeamDevice.mockClear();
  params.value = { host: 'h', switch: '1' };
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    const input = element.querySelector<HTMLTextAreaElement>('[data-testid="team-username"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, ' carol ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await signIn(element);
    expect(signInTeamDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        invitation: expect.objectContaining({ username: 'carol' }),
        password: 'one-time-password',
      }),
    );
    expect(element.querySelector('[data-testid="team-switch-confirm"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    element.remove();
    params.value = validLink;
  }
});

it.each(['system link', 'pasted link'] as const)(
  'asks to check an invitation fingerprint before showing the password (%s)',
  async (entry) => {
    signInTeamDevice.mockClear();
    params.value = entry === 'system link' ? validLink : {};
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () => root.render(<TeamSignInScreen />));
      if (entry === 'pasted link') {
        await type(element, 'team-invitation-link', `deepseekbot://team?i=${validLink.i}`);
        await press(element, 'team-invitation-open');
      }
      expect(element.querySelector('[data-testid="team-fingerprint"]')).not.toBeNull();
      expect(element.querySelector('[data-testid="team-password"]')).toBeNull();
      await press(element, 'team-fingerprint-cancel');
      expect(element.querySelector('[data-testid="team-invitation-link"]')).not.toBeNull();
      expect(element.querySelector('[data-testid="team-password"]')).toBeNull();
      expect(signInTeamDevice).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      element.remove();
      params.value = validLink;
    }
  },
);

it('refuses an invitation whose fingerprint conflicts with the saved Host', async () => {
  signInTeamDevice.mockClear();
  params.value = { i: inviteCode('b'.repeat(64)) };
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      t.teamSignIn.errors['fingerprint-mismatch'],
    );
    expect(element.querySelector('[data-testid="team-fingerprint"]')).toBeNull();
    expect(element.querySelector('[data-testid="team-password"]')).toBeNull();
    expect(signInTeamDevice).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    element.remove();
    params.value = validLink;
  }
});

it('shows eight rows of two groups on Android at maximum system text size', async () => {
  viewport.platform = 'android';
  viewport.fontScale = 2;
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    const rows = element.querySelector('[data-testid="team-fingerprint-rows"]')!;
    expect(Array.from(rows.children, (row) => row.textContent)).toEqual(Array(8).fill('aaaa aaaa'));
    vi.useFakeTimers();
    await press(element, 'team-fingerprint');
    expect(clipboard.setStringAsync).toHaveBeenLastCalledWith(Array(16).fill('aaaa').join(' '));
    const copyState = element.querySelector('[data-testid="team-fingerprint-copy-state"]')!;
    expect(copyState.textContent).toBe(t.fingerprintCopied);
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(copyState.textContent).toBe(t.fingerprintTapToCopy);
  } finally {
    vi.useRealTimers();
    act(() => root.unmount());
    element.remove();
    viewport.platform = 'web';
    viewport.fontScale = 1;
  }
});

it('signs in with a Host address and username after the fingerprint is confirmed', async () => {
  signInTeamDevice.mockClear();
  params.value = {};
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const type = async (id: string, value: string) => {
    const input = element.querySelector<HTMLTextAreaElement>(`[data-testid="${id}"]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = (id: string) =>
    act(async () => element.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
  try {
    await act(async () => root.render(<TeamSignInScreen />));
    await press('team-use-username');
    await type('team-address', 'studio.example');
    await type('team-username', 'Dana');
    await press('team-address-continue');
    expect(addressInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ route: 'https://studio.example', username: 'dana' }),
    );
    const rows = element.querySelector('[data-testid="team-fingerprint-rows"]')!;
    expect(Array.from(rows.children, (row) => row.textContent)).toEqual(
      Array(4).fill('bbbb bbbb bbbb bbbb'),
    );
    expect(element.querySelector('[data-testid="team-fingerprint-copy-state"]')?.textContent).toBe(
      t.fingerprintTapToCopy,
    );
    await press('team-fingerprint');
    expect(clipboard.setStringAsync).toHaveBeenCalledWith(Array(16).fill('bbbb').join(' '));
    expect(element.querySelector('[data-testid="team-fingerprint-copy-state"]')?.textContent).toBe(
      t.fingerprintCopied,
    );
    expect(element.querySelector('[data-testid="team-password"]')).toBeNull();
    await press('team-fingerprint-matches');
    await signIn(element);
    expect(signInTeamDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        invitation: expect.objectContaining({
          username: 'dana',
          routes: ['https://studio.example'],
        }),
      }),
    );
  } finally {
    act(() => root.unmount());
    element.remove();
    params.value = validLink;
  }
});
