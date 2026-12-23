import { randomUUID } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ReleaseChannelBackup } from '../release/channel.js';
import { classifyBackupFailure } from './failure.js';
import { ProfileBackupError } from './files.js';
import type { ProfileBackupSource } from './package.js';

const ATTEMPTS = 3;
const RETRY_MS = 1_000;

export function createSwitchBackup(options: {
  source: ProfileBackupSource;
  dir: string;
  exportBackup: (source: ProfileBackupSource, destination: string) => Promise<unknown>;
  pauseStartupMemoryScans?: () => { drained(): Promise<void>; release(): void } | undefined;
  retryMs?: number;
}): () => Promise<ReleaseChannelBackup> {
  const { source, dir } = options;
  return async () => {
    const pause = options.pauseStartupMemoryScans?.();
    try {
      await pause?.drained();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const createdAt = new Date().toISOString();
      const path = join(
        dir,
        `before-nightly-${source.version}-${createdAt.slice(0, 10)}-${randomUUID().slice(0, 8)}.botharness-backup`,
      );
      for (let attempt = 1; ; attempt += 1) {
        try {
          await options.exportBackup(source, path);
          break;
        } catch (error) {
          const moved = error instanceof ProfileBackupError && error.code === 'snapshot-changed';
          if (!moved || attempt >= ATTEMPTS) throw error;
          await delay(options.retryMs ?? RETRY_MS);
        }
      }
      return { path, version: source.version, createdAt, bytes: statSync(path).size };
    } catch (error) {
      throw classifyBackupFailure(error, {
        step: 'write',
        target: 'destination',
        version: source.version,
        profile: dirname(dirname(source.database.databasePath)),
        databasePath: source.database.databasePath,
        destination: dir,
      });
    } finally {
      pause?.release();
    }
  };
}
