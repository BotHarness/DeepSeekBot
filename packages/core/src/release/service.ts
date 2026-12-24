import { readFileSync } from 'node:fs';
import {
  nativeReleaseRuntime,
  releaseMetadata,
  evaluateReleaseManifest,
  type ReleaseRuntime,
  type ReleaseCompatibility,
} from './compatibility.js';
import { releaseComponentNames } from './component.js';

import {
  captureReleaseComposition,
  readReleaseIdentity,
  type ReleaseIdentity,
  type ReleaseIdentityFailure,
} from './identity.js';
import type { LoadedReleaseComponent } from './component.js';
import { followsVersion, type ReleaseChannel } from './channel.js';
import { isNightlyVersion } from '@botharness/host-protocol/release-channel';
import { BOT_HARNESS_SCHEMA_PLAN } from '../database/schema-plan.js';

import { pairReleaseLedgers, selectReleaseNotes, type ReleaseNote } from './notes.js';
import type { ReleaseRestarter } from './restart.js';
import { createUpdateRuns, type UpdateRunHandle, type UpdateRuns } from './update-runs.js';
import { compareVersions, isReleaseVersion } from './version.js';

export const RELEASE_PACKAGE = 'deepseekbot';
export const TOBS_PACKAGE = '@botharness/tobs';
export type ReleasePackage = typeof RELEASE_PACKAGE | typeof TOBS_PACKAGE;
export const RELEASE_NOTES_PACKAGE = '@botharness/core';
export const DEFAULT_RELEASE_REGISTRIES = [
  'https://registry.npmjs.org',
  'https://registry.npmmirror.com',
] as const;
export const DEFAULT_RELEASE_NOTE_SOURCES = [
  (version: string) => `https://cdn.jsdelivr.net/npm/${RELEASE_NOTES_PACKAGE}@${version}/`,
  (version: string) => `https://registry.npmmirror.com/${RELEASE_NOTES_PACKAGE}/${version}/files/`,
] as const;

export const RELEASE_CHECK_CACHE_MS = 6 * 60 * 60 * 1000;
export const RELEASE_FAILURE_CACHE_MS = 5 * 60 * 1000;
export const RELEASE_REQUEST_TIMEOUT_MS = 8_000;
const DIAGNOSTIC_CHARS = 2_000;
export const RELEASE_NETWORK_FAILURES = new Set([
  'network',
  'timeout',
  'not-found',
  'no-matching-version',
]);

export interface ReleaseLedgers {
  english: string;
  chinese: string;
}

export interface ReleaseInfo {
  profileId?: string;
  version: string;
  identity?: ReleaseIdentity;
  releases: ReleaseNote[];
}

export type ReleaseUpdate =
  | { status: 'unknown'; current: string; reason: ReleaseIdentityFailure }
  | {
      status: 'duplicate-packages';
      current: string;
      keep: ReleasePackage;
      remove: ReleasePackage;
      version: string;
    }
  | { status: 'development'; current: string }
  | { status: 'unavailable'; current: string }
  | { status: 'current'; current: string; latest: string }
  | { status: 'blocked'; current: string; latest: string; compatibility: ReleaseCompatibility }
  | {
      status: 'available';
      current: string;
      latest: string;
      releases: ReleaseNote[];
      package?: ReleasePackage;
      installable: boolean;
      compatibility?: ReleaseCompatibility;
      blockedLatest?: { version: string; compatibility: ReleaseCompatibility };
    }
  | { status: 'restart-required'; current: string; installed: string; restartable: boolean };

export type ReleaseInstallFailure =
  | 'identity-invalid'
  | 'unavailable'
  | 'invalid-version'
  | 'network'
  | 'incompatible'
  | 'build-blocked'
  | 'cancelled'
  | 'failed';

export type ReleaseInstall =
  | {
      status: 'installed';
      current: string;
      installed: string;
      restartable: boolean;
      applied: boolean;
    }
  | {
      status: 'failed';
      reason: ReleaseInstallFailure;
      diagnostic?: string;
      logPath?: string;
    };

export type ReleaseRestart =
  | { status: 'restarting' }
  | { status: 'failed'; reason: 'unavailable' | 'not-pending' | 'identity-invalid' };

type CheckResult = Exclude<
  ReleaseUpdate,
  { status: 'restart-required' } | { status: 'duplicate-packages' }
>;

interface Eligibility {
  compatibility: ReleaseCompatibility;
  opens: boolean;
}

interface ProfileBundle {
  name: string;
  installed: boolean;
  enabled?: boolean;
  version?: string;
}

type ProfileProduct =
  | { kind: 'single'; name: ReleasePackage; version?: string }
  | { kind: 'duplicate'; version?: string };

export interface ReleaseInstallerResult {
  application: string;
  error?: { code: string; diagnostic?: string };
  packageResult?: { kind?: string; output?: string; logPath?: string };
}

export interface ReleaseInstaller {
  listBundles(): Promise<readonly ProfileBundle[]>;
  installBundle(spec: string, options?: { requestId?: string }): Promise<ReleaseInstallerResult>;
  cancelInstall?(requestId: string): Promise<{ status: string }>;
}

export interface ReleaseService {
  info(since?: string): ReleaseInfo;
  update(force?: boolean): Promise<ReleaseUpdate>;
  install(version: string, beforeEffect?: () => void, requestId?: string): Promise<ReleaseInstall>;
  restart(beforeEffect?: (pendingVersion: string) => void): Promise<ReleaseRestart>;
}

export interface ReleaseServiceOptions {
  version: () => string;
  profileId?: string;
  profileBundles?: () => readonly string[];
  schemaGeneration?: number;
  runtime?: () => Promise<ReleaseRuntime | undefined>;
  warn?: (message: string) => void;
  identity?: () => ReleaseIdentity;
  ledgers: () => ReleaseLedgers | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
  channel?: () => ReleaseChannel;
  registries?: readonly string[];
  noteSources?: readonly ((version: string) => string)[];
  timeoutMs?: number;
  installer?: () => ReleaseInstaller | undefined;
  restarter?: () => ReleaseRestarter | undefined;
  runs?: UpdateRuns;
  diagnostics?: { restartRequested(version: string): void; restartFailed(): void };
}

function readFirst(candidates: readonly URL[]): string | undefined {
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }
  }
  return undefined;
}

export function installedRelease(moduleUrl: string): Pick<
  ReleaseServiceOptions,
  'version' | 'ledgers'
> & {
  identity(
    anchors?: readonly string[],
    loaded?: readonly LoadedReleaseComponent[],
  ): ReleaseIdentity;
} {
  const identity = readReleaseIdentity(moduleUrl);
  const qualified = new Map<string, ReturnType<typeof captureReleaseComposition>>();
  const ledger = (name: string): string | undefined =>
    readFirst([new URL(`../${name}`, moduleUrl), new URL(`../../../${name}`, moduleUrl)]);
  return {
    version: () =>
      identity.kind === 'release'
        ? identity.version
        : identity.kind === 'development'
          ? '0.0.0'
          : 'unknown',
    identity: (anchors = [], loaded = []) => {
      const key = JSON.stringify(anchors);
      let snapshot = qualified.get(key);
      if (snapshot === undefined) {
        snapshot = captureReleaseComposition(identity, moduleUrl, anchors);
        qualified.set(key, snapshot);
      }
      return snapshot(loaded);
    },
    ledgers: () => {
      const english = ledger('CHANGELOG.md');
      if (english === undefined) return undefined;
      return { english, chinese: ledger('CHANGELOG.zh.md') ?? english };
    },
  };
}

export function newestTag(
  tags: unknown,
  current: string,
  channel: ReleaseChannel = 'stable',
): string | undefined {
  if (typeof tags !== 'object' || tags === null) return undefined;
  const source = tags as Record<string, unknown>;
  const candidates = [source['latest'], source['next'], source['nightly']].filter(
    (value): value is string =>
      typeof value === 'string' && followsVersion(value, current, channel),
  );
  return candidates.sort(compareVersions).at(-1);
}

export function packageTarball(registry: string, name: string, version: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  return `${registry.replace(/\/+$/u, '')}/${name}/-/${base}-${version}.tgz`;
}

export function profileProduct(bundles: readonly ProfileBundle[]): ProfileProduct | undefined {
  const installed = bundles.filter((bundle) => bundle.installed);
  const tobs = installed.find((bundle) => bundle.name === TOBS_PACKAGE);
  const legacy = installed.find((bundle) => bundle.name === RELEASE_PACKAGE);
  if (tobs !== undefined && legacy !== undefined && tobs.enabled !== false) {
    const version = [tobs.version, legacy.version]
      .filter((value): value is string => value !== undefined && isReleaseVersion(value))
      .sort(compareVersions)
      .at(-1);
    return { kind: 'duplicate', ...(version === undefined ? {} : { version }) };
  }
  const bundle = legacy ?? tobs;
  if (bundle === undefined) return undefined;
  return {
    kind: 'single',
    name: legacy === undefined ? TOBS_PACKAGE : RELEASE_PACKAGE,
    ...(bundle.version === undefined ? {} : { version: bundle.version }),
  };
}

export function opensDatabase(manifest: unknown, version: string, generation: number): boolean {
  const target = releaseMetadata(releaseMetadata(manifest)?.['botharness'])?.['schemaGeneration'];
  return typeof target === 'number' ? target >= generation : !isNightlyVersion(version);
}

export function releaseInstallFailure(result: ReleaseInstallerResult): ReleaseInstall {
  const kind = result.packageResult?.kind;
  if (result.application === 'cancelled') return { status: 'failed', reason: 'cancelled' };
  const reason: ReleaseInstallFailure =
    result.error?.code === 'incompatible-version'
      ? 'incompatible'
      : kind === 'build-blocked'
        ? 'build-blocked'
        : kind !== undefined && RELEASE_NETWORK_FAILURES.has(kind)
          ? 'network'
          : 'failed';
  const diagnostic = (
    result.error?.diagnostic ??
    result.packageResult?.output ??
    (reason === 'failed' ? result.error?.code : undefined) ??
    ''
  ).trim();
  const logPath = result.packageResult?.logPath;
  return {
    status: 'failed',
    reason,
    ...(diagnostic.length === 0 ? {} : { diagnostic: diagnostic.slice(-DIAGNOSTIC_CHARS) }),
    ...(logPath === undefined ? {} : { logPath }),
  };
}

export function createLoadingReleaseService(source: ReleaseServiceOptions): ReleaseService {
  const options: ReleaseServiceOptions = {
    ...source,
    runs: source.runs ?? createUpdateRuns({ canceller: () => source.installer?.() }),
  };
  let ready: ReleaseService | undefined;
  const version = options.version();
  const current = (): ReleaseService => {
    const identity = options.identity?.();
    if (ready !== undefined && JSON.stringify(identity) === JSON.stringify(ready.info().identity))
      return ready;
    const checked: ReleaseIdentity | undefined =
      ready === undefined || identity?.kind === 'unknown'
        ? identity
        : { kind: 'unknown', reason: 'component-mismatch' };
    const service = createReleaseService({
      ...options,
      version: () => version,
      ...(checked === undefined ? {} : { identity: () => checked }),
    });
    if (ready === undefined && checked?.kind !== 'unknown') ready = service;
    return service;
  };
  return {
    info: (since) => current().info(since),
    update: (force) => current().update(force),
    install: (version, beforeEffect, requestId) =>
      current().install(version, beforeEffect, requestId),
    restart: (beforeEffect) => current().restart(beforeEffect),
  };
}

export function createReleaseService(options: ReleaseServiceOptions): ReleaseService {
  const identity = options.identity?.();
  const runningVersion = identity?.kind === 'unknown' ? 'unknown' : options.version();
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const registries = options.registries ?? DEFAULT_RELEASE_REGISTRIES;
  const noteSources = options.noteSources ?? DEFAULT_RELEASE_NOTE_SOURCES;
  const timeoutMs = options.timeoutMs ?? RELEASE_REQUEST_TIMEOUT_MS;
  let notes: ReleaseNote[] | undefined;
  const channelOf = options.channel ?? ((): ReleaseChannel => 'stable');
  let cached: { at: number; key: string; result: CheckResult } | undefined;
  let pending: { key: string; result: Promise<CheckResult> } | undefined;
  let installed: string | undefined;
  const runs = options.runs ?? createUpdateRuns({ canceller: () => options.installer?.() });

  const generation = options.schemaGeneration ?? BOT_HARNESS_SCHEMA_PLAN.targetGeneration;

  const readProduct = async (): Promise<
    { product: ProfileProduct; installer?: ReleaseInstaller } | undefined
  > => {
    const installer = options.installer?.();
    try {
      if (installer !== undefined) {
        const product = profileProduct(await installer.listBundles());
        return product === undefined ? undefined : { product, installer };
      }
    } catch {
      options.warn?.('release/profile could not list the installed bundles');
    }
    try {
      const product = profileProduct(
        (options.profileBundles?.() ?? []).map((name) => ({ name, installed: true })),
      );
      return product === undefined ? undefined : { product };
    } catch {
      return undefined;
    }
  };

  const updatable = identity?.kind !== 'unknown' && isReleaseVersion(runningVersion);

  const profileBundle = async (): Promise<
    { installer: ReleaseInstaller; name: ReleasePackage; version: string | undefined } | undefined
  > => {
    if (!updatable) return undefined;
    const found = await readProduct();
    return found?.installer === undefined || found.product.kind !== 'single'
      ? undefined
      : {
          installer: found.installer,
          name: found.product.name,
          version: found.product.version,
        };
  };

  const newerInProfile = (current: string, version: string | undefined): string | undefined =>
    version !== undefined && isReleaseVersion(version) && compareVersions(version, current) > 0
      ? version
      : undefined;

  const runInstall = async (
    version: string,
    run: UpdateRunHandle,
    beforeEffect?: () => void,
  ): Promise<ReleaseInstall> => {
    const current = runningVersion;
    if (identity?.kind === 'unknown') return { status: 'failed', reason: 'identity-invalid' };
    if (!isReleaseVersion(version) || compareVersions(version, current) <= 0) {
      return { status: 'failed', reason: 'invalid-version' };
    }
    const bundle = await profileBundle();
    if (bundle === undefined) return { status: 'failed', reason: 'unavailable' };
    const { installer, name } = bundle;
    const { compatibility: eligibility, opens } = await targetCompatibility(name, version);
    if (eligibility.status !== 'compatible')
      return {
        status: 'failed',
        reason: eligibility.status === 'incompatible' ? 'incompatible' : 'unavailable',
      };
    if (!opens)
      return {
        status: 'failed',
        reason: 'invalid-version',
        diagnostic: `${version} was built before ${current} and cannot open its database.`,
      };
    if (run.cancelled) return { status: 'failed', reason: 'cancelled' };
    beforeEffect?.();
    run.installing();
    const request = { requestId: run.id };
    let result: ReleaseInstallerResult;
    try {
      result = await installer.installBundle(`${name}@${version}`, request);
      if (result.error?.code === 'already-installed') {
        for (const registry of registries) {
          if (run.cancelled) return { status: 'failed', reason: 'cancelled' };
          result = await installer.installBundle(packageTarball(registry, name, version), request);
          if (!RELEASE_NETWORK_FAILURES.has(result.packageResult?.kind ?? '')) break;
        }
      }
    } catch (error) {
      return {
        status: 'failed',
        reason: 'failed',
        diagnostic: String(error).slice(-DIAGNOSTIC_CHARS),
      };
    }
    if (
      result.error !== undefined ||
      (result.application !== 'restart-required' && result.application !== 'applied')
    ) {
      return releaseInstallFailure(result);
    }
    installed = version;
    return {
      status: 'installed',
      current,
      installed: version,
      restartable: options.restarter?.() !== undefined,
      applied: result.application === 'applied',
    };
  };

  const installedNotes = (): ReleaseNote[] => {
    if (notes !== undefined) return notes;
    const ledgers = options.ledgers();
    notes = ledgers === undefined ? [] : pairReleaseLedgers(ledgers.english, ledgers.chinese);
    return notes;
  };

  const text = async (url: string): Promise<string | undefined> => {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      return response.ok ? await response.text() : undefined;
    } catch {
      return undefined;
    }
  };

  const json = async (url: string): Promise<unknown> => {
    const body = await text(url);
    try {
      return body === undefined ? undefined : JSON.parse(body);
    } catch {
      return undefined;
    }
  };
  const runtime = options.runtime ?? nativeReleaseRuntime;
  const manifestCompatibility = async (
    registry: string,
    name: ReleasePackage,
    version: string,
    host: ReleaseRuntime,
  ): Promise<Eligibility> => {
    const manifest = releaseMetadata(
      await json(`${registry}/${encodeURIComponent(name)}/${version}`),
    );
    const bundle = evaluateReleaseManifest(host, manifest, name, version);
    if (bundle.status !== 'compatible') return { compatibility: bundle, opens: true };
    const dependencies = releaseMetadata(manifest?.['dependencies']);
    const components: string[] = Object.values(releaseComponentNames);
    if (name === TOBS_PACKAGE) components.push(RELEASE_PACKAGE);
    const incomplete: Eligibility = {
      compatibility: {
        status: 'unknown',
        reason: 'metadata-unavailable',
        dshVersion: host.version,
      },
      opens: true,
    };
    if (components.some((component) => dependencies?.[component] !== version)) return incomplete;
    const provider = dependencies?.['@botharness/im-provider'];
    if (provider !== undefined && (typeof provider !== 'string' || !isReleaseVersion(provider)))
      return incomplete;
    const entries = components.map((component) => ({ name: component, version }));
    if (typeof provider === 'string')
      entries.push({ name: '@botharness/im-provider', version: provider });
    const results = await Promise.all(
      entries.map(async (entry) => {
        const metadata = await json(
          `${registry}/${encodeURIComponent(entry.name)}/${entry.version}`,
        );
        return {
          compatibility: evaluateReleaseManifest(host, metadata, entry.name, entry.version),
          opens:
            entry.name !== RELEASE_NOTES_PACKAGE || opensDatabase(metadata, version, generation),
        };
      }),
    );
    return {
      compatibility:
        results.find((result) => result.compatibility.status !== 'compatible')?.compatibility ??
        bundle,
      opens: results.every((result) => result.opens),
    };
  };
  const targetCompatibility = async (
    name: ReleasePackage,
    version: string,
  ): Promise<Eligibility> => {
    const host = await runtime();
    if (host === undefined)
      return { compatibility: { status: 'unknown', reason: 'runtime-unavailable' }, opens: true };
    for (const registry of registries) {
      const result = await manifestCompatibility(
        registry.replace(/\/+$/u, ''),
        name,
        version,
        host,
      );
      if (result.compatibility.status !== 'unknown') return result;
    }
    return {
      compatibility: {
        status: 'unknown',
        reason: 'metadata-unavailable',
        dshVersion: host.version,
      },
      opens: true,
    };
  };
  const latestVersion = async (
    name: ReleasePackage,
    current: string,
    channel: ReleaseChannel,
  ): Promise<{ latest: string; registry: string } | undefined> => {
    for (const source of registries) {
      const registry = source.replace(/\/+$/u, '');
      const latest = newestTag(
        await json(`${registry}/-/package/${encodeURIComponent(name)}/dist-tags`),
        current,
        channel,
      );
      if (latest !== undefined) return { latest, registry };
    }
    return undefined;
  };

  const newerNotes = async (current: string, latest: string): Promise<ReleaseNote[]> => {
    for (const source of noteSources) {
      const base = source(latest);
      const english = await text(`${base}CHANGELOG.md`);
      if (english === undefined) continue;
      const chinese = (await text(`${base}CHANGELOG.zh.md`)) ?? english;
      return selectReleaseNotes(pairReleaseLedgers(english, chinese), {
        after: current,
        through: latest,
      });
    }
    return [];
  };

  const check = async (channel: ReleaseChannel, name: ReleasePackage): Promise<CheckResult> => {
    const current = runningVersion;
    const deadline = Date.now() + 30_000;
    if (identity?.kind === 'unknown')
      return { status: 'unknown', current, reason: identity.reason };
    if (!isReleaseVersion(current)) return { status: 'development', current };
    const found = await latestVersion(name, current, channel);
    if (found === undefined) return { status: 'unavailable', current };
    const { latest, registry } = found;
    if (compareVersions(latest, current) <= 0) return { status: 'current', current, latest };
    const host = await runtime();
    if (host === undefined)
      return {
        status: 'blocked',
        current,
        latest,
        compatibility: { status: 'unknown', reason: 'runtime-unavailable' },
      };
    const available = async (
      version: string,
      compatibility: ReleaseCompatibility,
      refused?: { version: string; compatibility: ReleaseCompatibility },
    ): Promise<CheckResult> => ({
      status: 'available',
      current,
      latest: version,
      compatibility,
      ...(refused === undefined ? {} : { blockedLatest: refused }),
      package: name,
      installable: false,
      releases: await newerNotes(current, version),
    });
    const blocked = (version: string, compatibility: ReleaseCompatibility): CheckResult => {
      options.warn?.(
        `release/check blocked target=${version} compatibility=${compatibility.status}`,
      );
      return { status: 'blocked', current, latest: version, compatibility };
    };
    const incomplete = (): CheckResult =>
      blocked(latest, {
        status: 'unknown',
        reason: 'metadata-unavailable',
        dshVersion: host.version,
      });
    const newest = await manifestCompatibility(registry, name, latest, host);
    if (newest.compatibility.status === 'unknown') return blocked(latest, newest.compatibility);
    if (newest.compatibility.status === 'compatible' && newest.opens)
      return available(latest, newest.compatibility);
    let refused = newest.opens
      ? { version: latest, compatibility: newest.compatibility }
      : undefined;
    const packument = releaseMetadata(await json(`${registry}/${encodeURIComponent(name)}`));
    const versions = releaseMetadata(packument?.['versions']);
    if (versions === undefined) return incomplete();
    const candidates = Object.keys(versions)
      .filter(
        (version) =>
          followsVersion(version, current, channel) &&
          compareVersions(version, current) > 0 &&
          compareVersions(version, latest) < 0,
      )
      .sort((a, b) => compareVersions(b, a));
    for (const version of candidates) {
      if (Date.now() >= deadline) return incomplete();
      const { compatibility, opens } = await manifestCompatibility(registry, name, version, host);
      if (compatibility.status === 'unknown') return incomplete();
      if (!opens) continue;
      if (compatibility.status === 'compatible') return available(version, compatibility, refused);
      refused ??= { version, compatibility };
    }
    return refused === undefined
      ? { status: 'current', current, latest: current }
      : blocked(refused.version, refused.compatibility);
  };

  const checked = (name: ReleasePackage, force: boolean): Promise<CheckResult> => {
    const channel = channelOf();
    const key = `${channel} ${name}`;
    if (!force && cached?.key === key) {
      const age = now() - cached.at;
      const limit =
        cached.result.status === 'unavailable' ||
        cached.result.status === 'unknown' ||
        (cached.result.status === 'blocked' && cached.result.compatibility.status === 'unknown')
          ? RELEASE_FAILURE_CACHE_MS
          : RELEASE_CHECK_CACHE_MS;
      if (age < limit) return Promise.resolve(cached.result);
    }
    if (pending?.key === key) return pending.result;
    const run = {
      key,
      result: check(channel, name)
        .then((result) => {
          if (pending === run) cached = { at: now(), key, result };
          return result;
        })
        .finally(() => {
          if (pending === run) pending = undefined;
        }),
    };
    pending = run;
    return run.result;
  };

  return {
    info(since) {
      const version = runningVersion;
      return {
        version,
        ...(options.profileId === undefined ? {} : { profileId: options.profileId }),
        ...(identity === undefined ? {} : { identity }),
        releases: !isReleaseVersion(version)
          ? []
          : since === undefined
            ? installedNotes().filter((note) => compareVersions(note.version, version) === 0)
            : selectReleaseNotes(installedNotes(), { after: since, through: version }),
      };
    },
    async update(force = false) {
      const current = runningVersion;
      const found = await readProduct();
      const product = found?.product;
      if (product?.kind === 'duplicate' && product.version !== undefined)
        return {
          status: 'duplicate-packages',
          current,
          keep: TOBS_PACKAGE,
          remove: RELEASE_PACKAGE,
          version: product.version,
        };
      const single = product?.kind === 'single' ? product : undefined;
      const installable = updatable && single !== undefined && found?.installer !== undefined;
      const pendingVersion =
        installed ?? (installable ? newerInProfile(current, single.version) : undefined);
      if (pendingVersion !== undefined) {
        return {
          status: 'restart-required',
          current,
          installed: pendingVersion,
          restartable: options.restarter?.() !== undefined,
        };
      }
      const result = await checked(single?.name ?? RELEASE_PACKAGE, force);
      if (result.status !== 'available') return result;
      return { ...result, installable };
    },
    install(version, beforeEffect, requestId) {
      return (
        runs.run(
          { kind: 'release', name: RELEASE_PACKAGE, version },
          { requestId, joinable: beforeEffect === undefined },
          (run) => runInstall(version, run, beforeEffect),
        ) ?? Promise.resolve({ status: 'failed', reason: 'unavailable' })
      );
    },
    async restart(beforeEffect) {
      if (identity?.kind === 'unknown') return { status: 'failed', reason: 'identity-invalid' };
      const restarter = options.restarter?.();
      if (restarter === undefined) return { status: 'failed', reason: 'unavailable' };
      const pendingVersion =
        installed ?? newerInProfile(runningVersion, (await profileBundle())?.version);
      if (pendingVersion === undefined) return { status: 'failed', reason: 'not-pending' };
      beforeEffect?.(pendingVersion);
      options.diagnostics?.restartRequested(pendingVersion);
      try {
        restarter.restart();
      } catch (error) {
        options.diagnostics?.restartFailed();
        throw error;
      }
      return { status: 'restarting' };
    },
  };
}
