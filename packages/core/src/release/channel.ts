import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicWriteFile } from '../fs/atomic-write.js';
import {
  isNightlyVersion,
  RELEASE_CHANNELS,
  type ReleaseChannel,
  type ReleaseChannelBackup,
  type ReleaseChannelState,
} from '@botharness/host-protocol/release-channel';
import { isReleaseVersion } from './version.js';

export {
  isReleaseChannel,
  type ReleaseChannel,
  type ReleaseChannelBackup,
  type ReleaseChannelState,
} from '@botharness/host-protocol/release-channel';

export const RELEASE_CHANNEL_FILE = 'release-channel.json';

const backupSchema = z.object({
  path: z.string().min(1),
  version: z.string().min(1),
  createdAt: z.string().min(1),
  bytes: z.number().int().nonnegative(),
});
const settingsSchema = z.object({
  channel: z.enum(RELEASE_CHANNELS),
  backup: backupSchema.optional(),
});

export interface ReleaseChannelService {
  channel(): ReleaseChannel;
  state(): ReleaseChannelState;
  set(channel: ReleaseChannel): Promise<ReleaseChannelState>;
}

export function followsVersion(
  version: string,
  current: string,
  channel: ReleaseChannel = 'stable',
): boolean {
  if (!isReleaseVersion(version)) return false;
  if (!version.includes('-')) return true;
  if (isNightlyVersion(version)) return channel === 'nightly';
  return current.includes('-') && !isNightlyVersion(current);
}

export function createReleaseChannelService(options: {
  dir: string;
  version: () => string;
  backup: () => Promise<ReleaseChannelBackup>;
}): ReleaseChannelService {
  const file = join(options.dir, RELEASE_CHANNEL_FILE);
  let switching: Promise<ReleaseChannelState> | undefined;

  const read = (): z.infer<typeof settingsSchema> => {
    try {
      return settingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return { channel: 'stable' };
    }
  };

  const state = (): ReleaseChannelState => {
    const { channel, backup } = read();
    const version = options.version();
    const runningNightly = isNightlyVersion(version);
    return {
      channel,
      version,
      runningNightly,
      backupRequired: channel === 'stable' && !runningNightly,
      ...(backup === undefined || !existsSync(backup.path) ? {} : { backup }),
    };
  };

  const change = async (channel: ReleaseChannel): Promise<ReleaseChannelState> => {
    const before = state();
    if (before.channel === channel) return before;
    const backup =
      channel === 'nightly' && before.backupRequired ? await options.backup() : before.backup;
    mkdirSync(options.dir, { recursive: true });
    atomicWriteFile(
      file,
      `${JSON.stringify({ channel, ...(backup === undefined ? {} : { backup }) }, null, 2)}\n`,
      0o600,
    );
    return state();
  };

  return {
    channel: () => read().channel,
    state,
    set(channel) {
      const run = (switching ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => change(channel));
      switching = run;
      return run;
    },
  };
}
