#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { provenanceCommit } from './nightly-version.mjs';
import { parseReleaseLedger } from './release-ledger.mjs';
import { syncInstallGuidance } from './sync-install-guidance.mjs';

export const FOLLOW_UP_PREFIX = 'release-follow-up/';
const PACKAGES = ['@botharness/tobs', 'deepseekbot'];
const FIXTURES = 'packages/core/test/fixtures/release-upgrade';
const INSTALL_RELEASE = 'scripts/install-release.json';
const BODY_LIMIT = 120_000;
const root = fileURLToPath(new URL('..', import.meta.url));

export function followUpFor({ stable, installed, pulls }) {
  if (!semver.gt(stable, installed)) return undefined;
  const branch = `${FOLLOW_UP_PREFIX}v${stable}`;
  return { version: stable, branch, pull: pulls.find(({ head }) => head.ref === branch) };
}

export function staleFixtures(names, version) {
  const older = names
    .map((name) => ({ name, version: /^v(\d+\.\d+\.\d+)\.db\.gz$/u.exec(name)?.[1] }))
    .filter((fixture) => fixture.version && fixture.version !== version)
    .sort((left, right) => semver.rcompare(left.version, right.version));
  const line = `${semver.major(version)}.${semver.minor(version)}`;
  const kept = older.find((fixture) => !fixture.version.startsWith(`${line}.`)) ?? older[0];
  return older.filter((fixture) => fixture !== kept).map(({ name }) => name);
}

function datedRelease(markdown, version) {
  const releases = parseReleaseLedger(markdown).releases.filter(({ date }) => date);
  const index = releases.findIndex(({ identity }) => identity === version);
  if (index < 0) throw new Error(`The ledger has no dated ${version} release`);
  return { release: releases[index], previous: releases[index + 1]?.identity };
}

export function releaseNotes({ version, english, chinese, repository, packages = [] }) {
  const site = `https://tobs.app/r/v${version}`;
  const source = `https://github.com/${repository}`;
  const { previous } = datedRelease(english, version);
  const language = (heading, markdown, path, more) => {
    const { release } = datedRelease(markdown, version);
    const entries = release.sections
      .map(({ name, entries: items }) =>
        [`### ${name}`, '', ...items.map(({ text }) => `- ${text}`)].join('\n'),
      )
      .join('\n\n');
    const start = [`## ${heading}`, release.summary, release.notes?.replace(/^####/gmu, '###')];
    const link = `[${more}](${source}/blob/v${version}/${path})`;
    return {
      full: [...start, entries, link].filter(Boolean).join('\n\n'),
      short: [...start, link].filter(Boolean).join('\n\n'),
    };
  };
  const links = [
    `- **官网 / Website:** [Tobs](${site})`,
    `- **安装教程 / Installation:** [中文](${site}/install) · [English](${site}/install/en)`,
    `- **精确安装版本 / Exact install spec:** \`@botharness/tobs@${version}\` (\`tobs\`); compatibility: \`deepseekbot@${version}\` (\`deepseekbot\`).`,
    ...packages
      .filter(({ attested }) => !attested)
      .map(
        ({ name, integrity }) =>
          `- **npm integrity:** \`${name}\` \`${integrity}\` (no npm provenance / 没有 npm 来源证明)`,
      ),
  ].join('\n');
  const languages = [
    language('中文', chinese, 'CHANGELOG.zh.md', '完整中文更新日志'),
    language('English', english, 'CHANGELOG.md', 'Full changelog'),
  ];
  const comparison =
    previous &&
    `**完整对比 / Full comparison:** [v${previous}...v${version}](${source}/compare/v${previous}...v${version})`;
  const compose = (length) =>
    `${[links, ...languages.map((text) => text[length]), comparison].filter(Boolean).join('\n\n')}\n`;
  const full = compose('full');
  return full.length > BODY_LIMIT ? compose('short') : full;
}

export function followUpBody({ version, draftUrl, fixture, attested }) {
  return [
    `Tobs ${version} is the npm \`latest\` of both product packages. ${attested ? 'Their npm provenance names the tagged commit.' : 'npm has no provenance for them, so the source commit was not checked against the registry.'} This PR points the install guides at it.`,
    '',
    `- \`${INSTALL_RELEASE}\` and the install guides name ${version}.`,
    fixture
      ? `- The upgrade fixture for ${version} was written by the published package.`
      : `- The upgrade fixture for ${version} could not be made; see the \`fixture\` job and \`${FIXTURES}/README.md\`.`,
    '',
    '## Left for a person',
    '',
    `- Check the text the sync does not change: the tested DSH versions in \`docs/installation.md\` and \`docs/installation.zh.md\`, and the "What's new" tables in both READMEs.`,
    '- If this release shipped a new IM Provider, record it in `scripts/published-product-provider.json`.',
    `- Read and publish the [draft GitHub Release](${draftUrl}).`,
    '- After this PR merges, sync the site: run `BOTHARNESS=<this checkout> pnpm install:sync` in deepseekbot-site, merge that PR and push a `site-*` tag.',
  ].join('\n');
}

export function applyFollowUp(tree, { version, fixture }) {
  const path = join(tree, INSTALL_RELEASE);
  const record = { ...JSON.parse(readFileSync(path, 'utf8')), version };
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  syncInstallGuidance(tree);
  if (!fixture) return;
  const directory = join(tree, FIXTURES);
  copyFileSync(fixture, join(directory, `v${version}.db.gz`));
  for (const name of staleFixtures(readdirSync(directory), version)) rmSync(join(directory, name));
}

function git(args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  }).trim();
}

async function json(url, options) {
  const response = await fetch(url, options);
  if (!response.ok)
    throw Object.assign(
      new Error(
        `${options?.method ?? 'GET'} ${url}: ${response.status} ${(await response.text()).slice(0, 300)}`,
      ),
      { status: response.status },
    );
  return response.json();
}

export function checkedPackage({ name, version, commit, metadata, attestations }) {
  const latest = metadata['dist-tags'].latest;
  if (latest !== version) throw new Error(`${name} latest is ${latest}, not ${version}`);
  const built = attestations && provenanceCommit(attestations);
  if (attestations && built !== commit)
    throw new Error(`${name}@${version} was built from ${built}, but v${version} is ${commit}`);
  return {
    name,
    integrity: metadata.versions[version].dist.integrity,
    attested: Boolean(attestations),
  };
}

async function readBack(version, commit) {
  return Promise.all(
    PACKAGES.map(async (name) => {
      const encoded = encodeURIComponent(name);
      const [metadata, attestations] = await Promise.all([
        json(`https://registry.npmjs.org/${encoded}`),
        json(`https://registry.npmjs.org/-/npm/v1/attestations/${encoded}@${version}`).catch(
          (error) => {
            if (error.status !== 404) throw error;
          },
        ),
      ]);
      return checkedPackage({ name, version, commit, metadata, attestations });
    }),
  );
}

async function run([version, fixtureDirectory]) {
  if (!semver.valid(version) || semver.prerelease(version))
    throw new Error('Usage: release-follow-up.mjs <stable version> [fixture directory]');
  const repository = process.env.GITHUB_REPOSITORY ?? 'BotHarness/DeepSeekBot';
  const github = (path, method = 'GET', body) =>
    json(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repository}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${process.env.GH_TOKEN}`,
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
  const tag = `v${version}`;
  const packages = await readBack(version, git(['rev-list', '-1', tag]));

  const releases = await github('/releases?per_page=100');
  const draft =
    releases.find((release) => release.tag_name === tag) ??
    (await github('/releases', 'POST', {
      tag_name: tag,
      name: `Tobs ${tag}`,
      draft: true,
      body: releaseNotes({
        version,
        repository,
        packages,
        english: git(['show', `${tag}:CHANGELOG.md`]),
        chinese: git(['show', `${tag}:CHANGELOG.zh.md`]),
      }),
    }));
  console.log(`GitHub Release: ${draft.html_url}`);

  const candidate = fixtureDirectory && join(fixtureDirectory, `${tag}.db.gz`);
  const fixture = candidate && existsSync(candidate) ? resolve(candidate) : undefined;
  const branch = `${FOLLOW_UP_PREFIX}${tag}`;
  applyFollowUp(root, { version, fixture });
  git(['checkout', '--quiet', '-B', branch]);
  git(['add', '--all', '--', INSTALL_RELEASE, 'README.md', 'README.en.md', 'docs', FIXTURES]);
  git(['commit', '--quiet', '--no-verify', '-m', `docs(release): point install guides at ${tag}`]);
  git(['push', '--force', 'origin', `HEAD:refs/heads/${branch}`]);
  const pull = await github('/pulls', 'POST', {
    title: `docs(release): point install guides at ${tag}`,
    head: branch,
    base: 'main',
    body: followUpBody({
      version,
      draftUrl: draft.html_url,
      fixture: Boolean(fixture),
      attested: packages.every((entry) => entry.attested),
    }),
  });
  console.log(`Opened ${pull.html_url}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
