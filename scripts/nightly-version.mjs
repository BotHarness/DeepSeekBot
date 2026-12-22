#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { readComposedReleaseLedgers } from './change-fragments.mjs';
import { publicationOrder, publishedProductProvider } from './npm-prerelease.mjs';
import { productImProvider } from './product-artifacts.mjs';
import { parseReleaseLedger } from './release-ledger.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const registry = 'https://registry.npmjs.org';
export const NIGHTLY_PACKAGE = '@botharness/tobs';
export const PRODUCT_PATHS = [
  'packages',
  'patches',
  'changes',
  'CHANGELOG.md',
  'CHANGELOG.zh.md',
  'deploy/private-relay',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
  'tsconfig.json',
  'tsdown.config.ts',
  'tsdown.client.config.ts',
  'scripts/product-artifacts.mjs',
  'scripts/product-provider',
  'scripts/published-product-provider.json',
  'scripts/cloudflared-packages.mjs',
  'scripts/direct-edge-packages.mjs',
  'scripts/npm-prerelease.mjs',
];

export function nightlyBase(stable, sections) {
  if (semver.valid(stable) !== stable || semver.prerelease(stable))
    throw new Error(`Nightly needs the last stable version, got ${stable}`);
  return semver.inc(stable, sections.includes('Added') ? 'minor' : 'patch');
}

export function nightlyVersion({ stable, sections, date, published }) {
  if (!/^\d{8}$/.test(date)) throw new Error(`Nightly date must be YYYYMMDD, got ${date}`);
  const taken = published
    .map((version) => semver.prerelease(version))
    .filter((parts) => parts?.[0] === 'nightly' && String(parts[1]) === date)
    .map((parts) => Number(parts[2]) || 0);
  return `${nightlyBase(stable, sections)}-nightly.${date}.${Math.max(0, ...taken) + 1}`;
}

export function holdReason({ version, previous, provider, pinned, providerPublished }) {
  if (previous && semver.lt(version, previous))
    return `${version} is lower than the current nightly ${previous}`;
  if (provider.version !== pinned.version || !providerPublished)
    return `${provider.name}@${provider.version} has not been published by a stable release`;
  return undefined;
}

export async function publishedVersions(read) {
  const versions = await Promise.all(
    publicationOrder.map(async (name) =>
      Object.keys((await read(encodeURIComponent(name)))?.versions ?? {}),
    ),
  );
  return versions.flat();
}

export function provenanceCommit(attestations) {
  for (const { predicateType, bundle } of attestations?.attestations ?? []) {
    if (predicateType !== 'https://slsa.dev/provenance/v1') continue;
    const statement = JSON.parse(
      Buffer.from(bundle.dsseEnvelope.payload, 'base64').toString('utf8'),
    );
    const commit = statement.predicate?.buildDefinition?.resolvedDependencies?.find(
      (entry) => entry.digest?.gitCommit,
    )?.digest.gitCommit;
    if (/^[0-9a-f]{40}$/.test(commit ?? '')) return commit;
  }
  return undefined;
}

function changedSince(commit) {
  if (!commit) return { changed: true, reason: 'the last nightly has no recorded source commit' };
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], {
      cwd: root,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
  } catch {
    return { changed: true, reason: `${commit} is not an ancestor of this commit` };
  }
  const paths = execFileSync(
    'git',
    ['diff', '--name-only', commit, 'HEAD', '--', ...PRODUCT_PATHS],
    { cwd: root, encoding: 'utf8', shell: false, windowsHide: true },
  )
    .split('\n')
    .filter(Boolean);
  return paths.length > 0
    ? { changed: true, reason: `${paths.length} product files changed since ${commit}` }
    : { changed: false, reason: `no product file changed since ${commit}` };
}

async function registryJson(path) {
  const response = await fetch(`${registry}/${path}`, { headers: { accept: 'application/json' } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${path}`);
  return response.json();
}

async function main() {
  const metadata = await registryJson(encodeURIComponent(NIGHTLY_PACKAGE));
  if (!metadata) throw new Error(`${NIGHTLY_PACKAGE} is not on the npm registry`);
  const recorded = JSON.parse(
    readFileSync(resolve(root, 'scripts/install-release.json'), 'utf8'),
  ).version;
  const stable = semver.gt(metadata['dist-tags'].latest, recorded)
    ? metadata['dist-tags'].latest
    : recorded;
  const unreleased = parseReleaseLedger(readComposedReleaseLedgers(root).english).releases[0];
  const sections = unreleased.sections
    .filter((section) => section.entries.length > 0)
    .map((section) => section.name);
  const previous = metadata['dist-tags'].nightly;
  const previousCommit =
    previous === undefined
      ? undefined
      : provenanceCommit(
          await registryJson(
            `-/npm/v1/attestations/${encodeURIComponent(NIGHTLY_PACKAGE)}@${previous}`,
          ),
        );
  const { changed, reason } =
    previous === undefined
      ? { changed: true, reason: 'no nightly has been published yet' }
      : changedSince(previousCommit);
  const date = (process.env.NIGHTLY_DATE ?? new Date().toISOString().slice(0, 10)).replaceAll(
    '-',
    '',
  );
  const published = await publishedVersions(registryJson);
  const version = nightlyVersion({ stable, sections, date, published });
  const hold = holdReason({
    version,
    previous,
    provider: productImProvider,
    pinned: publishedProductProvider,
    providerPublished: Boolean(
      (await registryJson(encodeURIComponent(productImProvider.name)))?.versions?.[
        productImProvider.version
      ],
    ),
  });
  console.log(
    JSON.stringify({
      version,
      stable,
      previous,
      previousCommit,
      publish: changed && !hold,
      reason: hold ?? reason,
    }),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
