// @vitest-environment jsdom
import { act, Component, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  text: undefined as string | undefined,
  copied: [] as string[],
  back: vi.fn(),
  canGoBack: true,
}));
vi.mock('react-native', () => import('./react-native-shim'));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('react-native-svg', () => ({ default: () => null, Path: () => null }));
vi.mock('../src/ui/primitives/row-icon', () => ({ RowIcon: () => null }));
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('react-native-keyboard-controller', async () => import('./keyboard-controller-shim'));
vi.mock('react-native-gesture-handler', () => import('./gesture-handler-shim'));
vi.mock('react-native-reanimated', () => import('./reanimated-shim'));
vi.mock('react-native-worklets', () => ({
  scheduleOnRN: <A extends unknown[]>(callback: (...args: A) => void, ...args: A) =>
    callback(...args),
}));
vi.mock('../src/ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('expo-application', () => ({
  nativeApplicationVersion: '1.8.0',
  nativeBuildVersion: '18',
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'document' },
  File: class {
    get exists() {
      return native.text !== undefined;
    }
    create() {}
    textSync() {
      return native.text;
    }
    writeSync(text: string) {
      native.text = text;
    }
  },
}));
vi.mock('expo-clipboard', () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
  },
}));
vi.mock('expo-router', () => ({
  useRouter: () => ({
    back: native.back,
    canGoBack: () => native.canGoBack,
    replace: vi.fn(),
  }),
}));

import { AppFailure, ScreenFailure } from '../src/ui/shell/failure-screen';
import { LastErrorSetting } from '../src/ui/shell/last-error-setting';
import { t } from '../src/ui/strings';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class Boundary extends Component<
  { failure: typeof ScreenFailure; children: ReactNode },
  { error: Error | undefined }
> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  retry = async () => this.setState({ error: undefined });
  override render() {
    const { error } = this.state;
    const Failure = this.props.failure;
    return error === undefined ? this.props.children : <Failure error={error} retry={this.retry} />;
  }
}

let broken = true;
function Page() {
  if (broken) throw new Error('page broke');
  return <p>page works</p>;
}

let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  broken = true;
  native.canGoBack = true;
  native.copied = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(element: ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
}

async function press(id: string) {
  const target = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  await act(async () => target!.click());
}

it('shows a broken page as recoverable and opens it again', async () => {
  await render(
    <Boundary failure={ScreenFailure}>
      <Page />
    </Boundary>,
  );
  expect(host.textContent).toContain(t.errorReport.screenTitle);
  await press('failure-leave');
  expect(native.back).toHaveBeenCalledOnce();

  broken = false;
  await press('failure-retry');
  expect(host.textContent).toBe('page works');
});

it('offers no Back on a page with nothing behind it', async () => {
  native.canGoBack = false;
  await render(
    <Boundary failure={ScreenFailure}>
      <Page />
    </Boundary>,
  );
  expect(host.querySelector('[data-testid="failure-leave"]')).toBeNull();
});

it('copies the error and lists it in Settings', async () => {
  await render(
    <>
      <Boundary failure={AppFailure}>
        <Page />
      </Boundary>
      <LastErrorSetting />
    </>,
  );
  expect(host.textContent).toContain(t.errorReport.appTitle);
  await press('failure-copy');
  await press('settings-last-error');
  expect(native.copied).toHaveLength(2);
  expect(native.copied[0]).toContain('Detail: Error: page broke');
  expect(native.copied[1]).toBe(native.copied[0]);
});
