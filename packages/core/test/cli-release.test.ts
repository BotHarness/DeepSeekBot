import { describe, expect, it } from 'vitest';
import { createReleaseService } from '../src/release/service.js';

import { host, invoke, ok } from './cli-host-admin-fixture.js';

describe('release commands', () => {
  it('exposes the Host identity and preserves its coded update/restart refusal', async () => {
    const service = createReleaseService({
      version: () => 'unknown',
      ledgers: () => undefined,
      identity: () => ({ kind: 'unknown', reason: 'component-mismatch' }),
    });
    const live = await host(async (method, args) =>
      ok(
        method === 'releaseInfo'
          ? service.info()
          : method === 'releaseUpdate'
            ? await service.update()
            : method === 'releaseInstall'
              ? await service.install(String(args['version']))
              : await service.restart(),
      ),
    );
    expect((await invoke(['release-info'], live.url)).json.identity).toEqual({
      kind: 'unknown',
      reason: 'component-mismatch',
    });
    expect((await invoke(['release-check'], live.url)).json).toEqual({
      status: 'unknown',
      current: 'unknown',
      reason: 'component-mismatch',
    });
    for (const argv of [
      ['release-install', '2.0.0', '--confirm'],
      ['release-restart', '--confirm'],
    ]) {
      const refused = await invoke(argv, live.url);
      expect(refused.code).not.toBe(0);
      expect(refused.json.error.code).toBe('release-identity-invalid');
    }
  });
  it('prints the terminal commands for the installed package', async () => {
    let update: Record<string, unknown> = {
      status: 'available',
      latest: '1.2.0',
      package: '@botharness/tobs',
      installable: false,
    };
    const live = await host(() => ok(update));
    expect((await invoke(['release-check'], live.url)).json.next).toEqual([
      'dsh plugin --profile <profile> add @botharness/tobs@1.2.0',
    ]);
    update = {
      status: 'duplicate-packages',
      keep: '@botharness/tobs',
      remove: 'deepseekbot',
      version: '1.2.0',
    };
    expect((await invoke(['release-check'], live.url)).json.next).toEqual([
      'dsh plugin --profile <profile> remove deepseekbot',
      'dsh plugin --profile <profile> add @botharness/tobs@1.2.0',
    ]);
  });
  it('checks, installs and restarts only with --confirm', async () => {
    const live = await host((method, args) =>
      ok(
        method === 'releaseUpdate'
          ? { status: 'available', current: '1.1.0', latest: '1.2.0', installable: true }
          : method === 'releaseInstall'
            ? {
                status: 'installed',
                current: '1.1.0',
                installed: args['version'],
                restartable: true,
              }
            : { status: 'restarting' },
      ),
    );
    expect((await invoke(['release-check'], live.url)).json.latest).toBe('1.2.0');
    for (const argv of [['release-install', '1.2.0'], ['release-restart'], ['release-install']]) {
      const refused = await invoke(argv, live.url);
      expect(refused.code).not.toBe(0);
      expect(refused.json.error.code).toBe('usage');
    }
    expect((await invoke(['release-install', '1.2.0', '--confirm'], live.url)).json.status).toBe(
      'installed',
    );
    expect((await invoke(['release-restart', '--confirm'], live.url)).json).toEqual({
      status: 'restarting',
    });
    expect(live.calls).toEqual([
      { method: 'releaseUpdate', args: {} },
      { method: 'releaseInstall', args: { version: '1.2.0' } },
      { method: 'releaseRestart', args: {} },
    ]);
  });

  it('shows and sets the update channel, and needs --confirm for Nightly', async () => {
    const live = await host((method, args) =>
      method === 'releaseChannelSet' && args['channel'] === 'nightly'
        ? { ok: false, error: { code: 'disk-space-insufficient', message: 'No space.' } }
        : ok({ channel: 'stable' }),
    );
    expect((await invoke(['release-channel'], live.url)).json).toEqual({ channel: 'stable' });
    for (const argv of [
      ['release-channel-set'],
      ['release-channel-set', 'beta', '--confirm'],
      ['release-channel-set', 'nightly'],
    ])
      expect((await invoke(argv, live.url)).json.error.code).toBe('usage');
    expect((await invoke(['release-channel-set', 'stable'], live.url)).json.channel).toBe('stable');
    const refused = await invoke(['release-channel-set', 'nightly', '--confirm'], live.url);
    expect(refused.code).not.toBe(0);
    expect(refused.json.error.code).toBe('disk-space-insufficient');
    expect(live.calls).toEqual([
      { method: 'releaseChannel', args: {} },
      { method: 'releaseChannelSet', args: { channel: 'stable' } },
      { method: 'releaseChannelSet', args: { channel: 'nightly' } },
    ]);
  });

  it('turns a failed install or restart into a coded failure', async () => {
    const live = await host((method) =>
      ok(
        method === 'releaseInstall'
          ? { status: 'failed', reason: 'network', diagnostic: 'registry timed out' }
          : { status: 'failed', reason: 'not-pending' },
      ),
    );
    const install = await invoke(['release-install', '9.9.9', '--confirm'], live.url);
    expect(install.code).not.toBe(0);
    expect(install.json.error.code).toBe('release-network');
    expect(install.json.error.message).toContain('registry timed out');
    const restart = await invoke(['release-restart', '--confirm'], live.url);
    expect(restart.json.error.code).toBe('release-not-pending');
  });
});
