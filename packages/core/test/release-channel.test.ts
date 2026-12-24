import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReleaseAdapterMethods } from '../src/features/release/methods.js';
import { exportProfileBackup } from '../src/features/profile-storage/backup.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { createCore, type BotHarnessCore } from '../src/plugin.js';
import { ProfileBackupError } from '../src/portability/files.js';
import { inspectProfileBackup, type ProfileBackupSource } from '../src/portability/package.js';
import { createSwitchBackup } from '../src/portability/switch-backup.js';
import { createReleaseChannelService, RELEASE_CHANNEL_FILE } from '../src/release/channel.js';
import { createReleaseService } from '../src/release/service.js';
import { createTempRoot } from './helpers.js';
import { testReleaseRuntime } from './release-registry-fixture.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const NIGHTLY = '1.8.2-nightly.20261222.1';
const components = ['core', 'ui', 'browser', 'computer'].map((name) => `@botharness/${name}`);

const GENERATION = BOT_HARNESS_SCHEMA_PLAN.targetGeneration;

async function registry(
  tags: Record<string, string>,
  generations: Record<string, number | undefined> = {},
) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url!);
    if (path === '/-/package/deepseekbot/dist-tags') {
      response.end(JSON.stringify(tags));
      return;
    }
    if (path === '/deepseekbot') {
      response.end(
        JSON.stringify({
          versions: Object.fromEntries(
            [...Object.values(tags), ...Object.keys(generations)].map((entry) => [entry, {}]),
          ),
        }),
      );
      return;
    }
    const [, name, version] = /^\/((?:@botharness\/)?[a-z]+)\/(\d[^/]*)$/u.exec(path) ?? [];
    if (name === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.end(
      JSON.stringify({
        name,
        version,
        engines: { dsh: '>=0.2.0-rc.2 <0.3.0-0' },
        ...(name === 'deepseekbot'
          ? { dependencies: Object.fromEntries(components.map((part) => [part, version])) }
          : name === '@botharness/core'
            ? {
                botharness: {
                  schemaGeneration: version! in generations ? generations[version!] : GENERATION,
                },
              }
            : {}),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function fixture(version = '1.8.1') {
  const dir = createTempRoot('bh-release-channel-');
  let count = 0;
  const backup = vi.fn(async () => {
    const path = join(dir, `backup-${++count}`);
    writeFileSync(path, 'backup');
    return { path, version, createdAt: '2026-12-22T00:00:00.000Z', bytes: 6 };
  });
  const channel = createReleaseChannelService({ dir, version: () => version, backup });
  return { dir, backup, channel };
}

function updates(
  registries: string[],
  version: string,
  channel: ReturnType<typeof fixture>['channel'],
) {
  return createReleaseService({
    version: () => version,
    ledgers: () => undefined,
    runtime: testReleaseRuntime,
    noteSources: [],
    registries,
    channel: channel.channel,
  });
}

describe('update channel', () => {
  it('reaches a nightly after the switch and returns to a newer stable release', async () => {
    const tags: Record<string, string> = { latest: '1.8.1', nightly: NIGHTLY };
    const url = await registry(tags);
    const { channel } = fixture();
    const stable = updates([url], '1.8.1', channel);
    expect(await stable.update()).toMatchObject({ status: 'current', latest: '1.8.1' });
    await channel.set('nightly');
    expect(await stable.update()).toMatchObject({ status: 'available', latest: NIGHTLY });

    const back = fixture(NIGHTLY).channel;
    const running = updates([url], NIGHTLY, back);
    tags['nightly'] = '1.8.3-nightly.20261224.1';
    expect(await running.update()).toMatchObject({ status: 'current', latest: '1.8.1' });
    tags['latest'] = '1.8.2';
    expect(await running.update(true)).toMatchObject({ status: 'available', latest: '1.8.2' });
  });

  it.each([
    ['an older database', GENERATION - 1],
    ['no recorded database', undefined],
  ])('skips a nightly with a higher version but an earlier build and %s', async (_, generation) => {
    const stale = '1.9.0-nightly.20261224.1';
    const tags: Record<string, string> = { latest: '1.8.1', nightly: stale };
    const url = await registry(tags, { [stale]: generation });
    const { channel } = fixture();
    await channel.set('nightly');
    const installBundle = vi.fn(async () => ({ application: 'restart-required' }));
    const service = createReleaseService({
      version: () => '1.8.1',
      ledgers: () => undefined,
      runtime: testReleaseRuntime,
      noteSources: [],
      registries: [url],
      channel: channel.channel,
      installer: () => ({
        listBundles: async () => [{ name: 'deepseekbot', installed: true }],
        installBundle,
      }),
    });
    expect(await service.update()).toMatchObject({ status: 'current', current: '1.8.1' });
    expect(await service.install(stale)).toMatchObject({
      status: 'failed',
      reason: 'invalid-version',
    });
    expect(installBundle).not.toHaveBeenCalled();
    tags['latest'] = '1.8.2';
    expect(await service.update(true)).toMatchObject({ status: 'available', latest: '1.8.2' });
    tags['nightly'] = '1.9.0-nightly.20261224.2';
    expect(await service.update(true)).toMatchObject({
      status: 'available',
      latest: '1.9.0-nightly.20261224.2',
    });
  });

  it('does not move a nightly to a stable release that cannot open its database', async () => {
    const running = '1.9.0-nightly.20261230.1';
    const url = await registry({ latest: '1.9.0' }, { '1.9.0': GENERATION - 1 });
    expect(await updates([url], running, fixture(running).channel).update()).toMatchObject({
      status: 'current',
      current: running,
    });
  });

  it('answers a check started on the old channel without caching it for the new one', async () => {
    const { channel } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const service = createReleaseService({
      version: () => '1.8.1',
      ledgers: () => undefined,
      runtime: async () => undefined,
      registries: ['https://registry.test'],
      channel: channel.channel,
      fetchImpl: async () => {
        if (++calls === 1) await gate;
        return Response.json({ latest: '1.8.1', nightly: NIGHTLY });
      },
    });
    const old = service.update();
    await vi.waitFor(() => expect(calls).toBe(1));
    await channel.set('nightly');
    expect(await service.update()).toMatchObject({ latest: NIGHTLY });
    release();
    expect(await old).toMatchObject({ status: 'current' });
    expect(await service.update()).toMatchObject({ latest: NIGHTLY });
  });

  it('starts on Stable, backs up before Nightly and keeps the choice across a restart', async () => {
    const { dir, backup, channel } = fixture();
    expect(channel.state()).toEqual({
      channel: 'stable',
      version: '1.8.1',
      runningNightly: false,
      backupRequired: true,
    });
    const [first, second] = await Promise.all([channel.set('nightly'), channel.set('nightly')]);
    expect(first).toEqual(second);
    expect(backup).toHaveBeenCalledOnce();
    expect(first).toMatchObject({ channel: 'nightly', backup: { version: '1.8.1' } });
    const reopened = createReleaseChannelService({ dir, version: () => NIGHTLY, backup });
    expect(reopened.state()).toMatchObject({
      channel: 'nightly',
      runningNightly: true,
      backup: { version: '1.8.1' },
    });
    await reopened.set('stable');
    expect(await reopened.set('nightly')).toMatchObject({ backup: { version: '1.8.1' } });
    expect(backup).toHaveBeenCalledOnce();
    rmSync(first.backup!.path);
    expect(reopened.state()).not.toHaveProperty('backup');
  });

  it('takes a fresh backup when a stable install switches again', async () => {
    const { backup, channel } = fixture();
    await channel.set('nightly');
    await channel.set('stable');
    await channel.set('nightly');
    expect(backup).toHaveBeenCalledTimes(2);
  });

  it('reads a damaged choice as Stable and can replace it', async () => {
    const { dir, channel } = fixture();
    writeFileSync(join(dir, RELEASE_CHANNEL_FILE), '{"channel":"beta"}');
    expect(channel.channel()).toBe('stable');
    await channel.set('nightly');
    expect(channel.channel()).toBe('nightly');
  });
});

describe('backup before Nightly', () => {
  async function host() {
    const root = createTempRoot('bh-switch-backup-');
    const core: BotHarnessCore = createCore({ dshHome: join(root, 'home') });
    closers.push(async () => {
      await core.runtime.close();
      core.schedules.close();
      core.externalMessaging.close();
      core.operationalDatabase.close();
    });
    const source: ProfileBackupSource = {
      database: core.operationalDatabase,
      registry: core.registry,
      deletions: core.deletions,
      attachments: core.attachments,
      purge: core.contentPurge,
      version: '1.8.1',
      runtimeVersions: async () => ({ host: null, tools: null }),
      sessionCount: () => 0,
    };
    return { root, source, dir: join(root, 'home', 'botharness', 'release-backups') };
  }

  it('writes a backup this version can restore', async () => {
    const { source, dir } = await host();
    const backup = await createSwitchBackup({ source, dir, exportBackup: exportProfileBackup })();
    const archive = readFileSync(backup.path);
    expect(inspectProfileBackup(archive).manifest.producer.botharness).toBe('1.8.1');
    expect(backup).toMatchObject({ version: '1.8.1', bytes: archive.length });
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('retries while the Profile is changing, then refuses and stays on Stable', async () => {
    const { root, source, dir } = await host();
    const exportBackup = vi.fn(async () => {
      throw new ProfileBackupError('snapshot-changed', 'Profile changed during capture; retry');
    });
    const release = vi.fn();
    const methods = createReleaseAdapterMethods({
      releaseChannel: createReleaseChannelService({
        dir: root,
        version: () => '1.8.1',
        backup: createSwitchBackup({
          source,
          dir,
          exportBackup,
          retryMs: 1,
          pauseStartupMemoryScans: () => ({ drained: async () => undefined, release }),
        }),
      }),
    });
    expect(await methods.releaseChannelSet({ channel: 'nightly' })).toMatchObject({
      ok: false,
      error: { code: 'snapshot-changed' },
    });
    expect(exportBackup).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledOnce();
    expect(methods.releaseChannel()).toMatchObject({ value: { channel: 'stable' } });
    expect(await methods.releaseChannelSet({ channel: 'beta' })).toMatchObject({
      error: { code: 'invalid-input' },
    });
  });
});
