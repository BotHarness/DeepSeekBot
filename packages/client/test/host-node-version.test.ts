import { afterEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ version: '0.3.0-rc.4' }));
vi.mock('@botharness/host-protocol/node/dsh-runtime', () => ({
  nativeReleaseRuntime: async () => runtime,
}));

import { apply } from '../src/index.js';

const versions = process.versions;

function start(node: string, electron?: string) {
  Object.defineProperty(process, 'versions', {
    configurable: true,
    value: { ...versions, node, ...(electron === undefined ? {} : { electron }) },
  });
  const warn = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  let respond: (() => Promise<Response>) | undefined;
  const child = {
    connection: {
      fetch: {
        register: (route: { fetch: () => Promise<Response> }) => {
          respond = route.fetch;
          return () => undefined;
        },
      },
    },
    effect: (factory: () => unknown) => factory(),
  };
  apply({
    inject: (deps: string[], callback: (ctx: unknown) => unknown) => {
      if (deps.includes('connection')) callback(child);
    },
  } as never);
  return { warn, body: async () => (await respond!()).json() };
}

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, 'versions', { configurable: true, value: versions });
  runtime.version = '0.3.0-rc.4';
});

describe('Host Node version', () => {
  it('warns once at startup when DSH 0.3 runs on a Node it does not support', async () => {
    const { warn, body } = start('24.21.0');
    expect(await body()).toMatchObject({ dshVersion: '0.3.0-rc.4', nodeVersion: '24.21.0' });
    expect(warn.mock.calls).toEqual([
      [
        'botharness: DSH 0.3.0-rc.4 needs Node ^24.22.3 || >=26.13.1, but this Host runs on Node 24.21.0. Update Node, then restart the Host.\n',
      ],
    ]);
  });

  it.each([
    ['a supported Node', '0.3.0-rc.4', '24.22.3', undefined],
    ['an older DSH', '0.2.2-rc.1', '24.21.0', undefined],
    ['the Node inside DSH Desktop', '0.3.0-rc.4', '24.21.0', '40.0.0'],
  ])('stays quiet on %s', async (_name, dsh, node, electron) => {
    runtime.version = dsh;
    const { warn, body } = start(node, electron);
    await body();
    expect(warn).not.toHaveBeenCalled();
  });
});
