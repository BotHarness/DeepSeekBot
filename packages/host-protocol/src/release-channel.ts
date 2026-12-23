import { isReleaseVersion } from './release-version.js';

export const RELEASE_CHANNELS = ['stable', 'nightly'] as const;
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

export interface ReleaseChannelBackup {
  path: string;
  version: string;
  createdAt: string;
  bytes: number;
}

export interface ReleaseChannelState {
  channel: ReleaseChannel;
  version: string;
  runningNightly: boolean;
  backupRequired: boolean;
  backup?: ReleaseChannelBackup;
}

export function isReleaseChannel(value: unknown): value is ReleaseChannel {
  return RELEASE_CHANNELS.some((channel) => channel === value);
}

export function isNightlyVersion(version: string): boolean {
  return isReleaseVersion(version) && /^[^-]+-nightly(?:\.|$)/u.test(version);
}
