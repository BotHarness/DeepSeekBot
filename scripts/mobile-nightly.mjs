#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createIndex, importClosure } from './ci-plan.mjs';
import { appStoreClient, fileSha256, playClient } from './mobile-stores.mjs';
import { parseChangeFragment } from './release-ledger.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
export const PACKAGE_NAME = 'app.deepseekbot.mobile';
export const RELEASE_TAG = 'mobile-nightly';
export const DOWNLOADS = 'https://download.tobs.app';
export const KEPT_APKS = 14;
const BUCKET = 'tobs-downloads';
const R2_ENDPOINT = 'https://332e72d480d7cb3e60ee671d3ca0cad0.r2.cloudflarestorage.com';
export const MOBILE_PATHS = [
  'apps/mobile',
  'packages/host-client',
  'packages/host-protocol',
  'patches',
  'pnpm-workspace.yaml',
  '.easignore',
  ':(exclude)apps/mobile/test',
  ':(exclude)apps/mobile/scripts',
  ':(exclude)apps/mobile/.maestro',
  ':(exclude)apps/mobile/captures',
  ':(exclude)apps/mobile/store',
  ':(exclude,glob)apps/mobile/*.md',
  ':(exclude,glob)packages/*/test/**',
];
const MOBILE_SOURCE =
  /^(?:apps\/mobile\/(?:app|src|modules)|packages\/host-(?:client|protocol)\/src)\/.*\.[cm]?[jt]sx?$/;
const CERTIFICATE_KEY = 'android/certificate.json';
const RELEASE_FILE = 'apps/mobile/release.json';
const SETTINGS = [
  'EXPO_TOKEN',
  'ASC_API_PRIVATE_KEY',
  'ASC_API_KEY_ID',
  'ASC_API_ISSUER_ID',
  'GCP_WORKLOAD_IDENTITY_PROVIDER',
  'GCP_PLAY_SERVICE_ACCOUNT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
];

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  });
}
const git = (...args) => run('git', args);
const lines = (text) => text.split('\n').filter(Boolean);

function isAncestor(older, newer) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', older, newer], {
      cwd: root,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

export function missingSettings(env) {
  return SETTINGS.filter((name) => !env[name]);
}

export function newestGreen(commits, green) {
  const passed = new Set(green);
  return commits.find((commit) => passed.has(commit));
}

export function decide({ missing, commit, last, behind, changed }) {
  if (missing.length > 0)
    return { publish: false, reason: `not set up yet: ${missing.join(', ')}` };
  if (!commit)
    return {
      publish: false,
      reason: `no recent commit on main with ${RELEASE_FILE} passed verify`,
    };
  if (!last) return { publish: true, reason: 'no nightly has been recorded yet' };
  if (behind) return { publish: false, reason: `${commit} is older than the last nightly` };
  if (!last.ios?.done || !last.android?.done)
    return { publish: true, reason: 'the last nightly did not reach both stores' };
  return changed > 0
    ? { publish: true, reason: `${changed} mobile files changed since ${last.commit}` }
    : { publish: false, reason: `no mobile file changed since ${last.commit}` };
}

const FALLBACK = { en: 'Fixes and improvements.', zh: '修复和改进。' };

const CROSSES = /[\u2715\u2716\u2717\u2718\u274c\u274e]/gu;
const REFUSED_SYMBOLS = /[\u2600-\u27bf\u{1f000}-\u{1faff}\ufe0f\u200d]/gu;
const storeText = (text) => text.replace(CROSSES, '×').replace(REFUSED_SYMBOLS, '');

export function composeNotes(entries, language, limit) {
  let text = '';
  for (const entry of entries) {
    const plain = storeText(entry.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replaceAll('**', ''));
    const next = `${text}${text ? '\n' : ''}• ${plain}`;
    if (next.length > limit) continue;
    text = next;
  }
  return text || FALLBACK[language];
}

export function mobilePaths(files, read) {
  const index = createIndex(files, read);
  const traced = new Set();
  for (const file of files)
    if (MOBILE_SOURCE.test(file) && !traced.has(file))
      for (const input of importClosure(index, file)) traced.add(input);
  return [...MOBILE_PATHS, ...[...traced].filter((path) => !MOBILE_SOURCE.test(path)).sort()];
}

export function mobilePathsAt(commit, folder = root) {
  const show = (...args) => run('git', args, { cwd: folder });
  const names = (...args) =>
    show(...args, '-z', '--name-only', commit)
      .split('\0')
      .filter(Boolean);
  const differs = new Set(names('diff', '--no-renames'));
  return mobilePaths(names('ls-tree', '-r'), (file) =>
    differs.has(file)
      ? show('show', `${commit}:${file}`)
      : readFileSync(join(folder, file), 'utf8'),
  );
}

function changeEntries(from, to, paths) {
  const entries = { en: [], zh: [] };
  if (!from || !isAncestor(from, to)) return entries;
  for (const commit of lines(git('rev-list', '--first-parent', '--reverse', `${from}..${to}`))) {
    const range = [`${commit}^1`, commit];
    if (lines(git('diff', '--name-only', ...range, '--', ...paths)).length === 0) continue;
    for (const path of lines(
      git('diff', '--name-only', '--diff-filter=A', ...range, '--', 'changes/*.md'),
    )) {
      const fragment = parseChangeFragment(git('show', `${commit}:${path}`), path);
      entries.en.push(...fragment.english.map((entry) => entry.text));
      entries.zh.push(...fragment.chinese.map((entry) => entry.text));
    }
  }
  return entries;
}

export function storeBuilds(builds, version) {
  const pick = (platform) => {
    const build = builds.find((entry) => entry.platform === platform);
    if (build?.status !== 'FINISHED') throw new Error(`EAS has no finished ${platform} build`);
    if (build.appVersion !== version)
      throw new Error(`EAS built ${platform} ${build.appVersion}, expected ${version}`);
    if (!/^\d+$/.test(build.appBuildVersion ?? ''))
      throw new Error(`EAS gave ${platform} no build number`);
    return { buildId: build.id, number: Number(build.appBuildVersion) };
  };
  return { ios: pick('IOS'), android: pick('ANDROID') };
}

export function appendRecord(records, record) {
  return [record, ...records.filter((entry) => entry.run !== record.run)].sort(
    (a, b) => Number(b.run) - Number(a.run),
  );
}

export function assertNewest(records, run) {
  if (records.some((record) => Number(record.run) > Number(run)))
    throw new Error('A newer nightly is recorded, so this older run cannot replace it');
}

export function withdrawnBuilds(value = '') {
  return new Set(
    value
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number),
  );
}
const isWithdrawn = (versionCode) =>
  withdrawnBuilds(process.env.MOBILE_WITHDRAWN_BUILDS).has(versionCode);

export function stableWork({ versionCode, current, served, source, release }) {
  const name = source && `tobs-${source.version}-${versionCode}.apk`;
  return {
    download:
      versionCode > (current?.versionCode ?? 0) ||
      (versionCode === current?.versionCode && !served?.includes(basename(current.url))),
    github: Boolean(source) && !release?.assets.some((asset) => asset.name === name),
  };
}

export function expiredApks(records, kept = KEPT_APKS) {
  return records
    .map((record) => record.android?.apk?.name)
    .filter(Boolean)
    .slice(kept);
}

export function apkIdentity(badging, certificates, manifest) {
  const identity = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(
    badging,
  );
  const signers = certificates
    .split('\n')
    .filter((line) => !line.startsWith('Source Stamp'))
    .map((line) => /certificate SHA-256 digest: ([0-9a-f]{64})/.exec(line)?.[1])
    .filter(Boolean);
  if (!identity || signers.length === 0) throw new Error('Cannot read the APK identity');
  return {
    packageName: identity[1],
    versionCode: Number(identity[2]),
    version: identity[3],
    certificates: signers,
    protectedByPlay: manifest.includes('com.pairip.'),
  };
}

export function assertApk(actual, expected) {
  for (const key of ['packageName', 'versionCode'])
    if (actual[key] !== expected[key])
      throw new Error(`APK ${key} is ${actual[key]}, expected ${expected[key]}`);
  if (!actual.certificates.includes(expected.certificate))
    throw new Error(
      `APK is signed by ${actual.certificates.join(', ')}, expected ${expected.certificate}`,
    );
  if (actual.protectedByPlay)
    throw new Error(
      `Google Play put its automatic protection in build ${actual.versionCode}, so the APK only opens when Google Play installed it. Turn the protection off in Play Console and make a new build; see docs/agents/mobile-nightly.md`,
    );
}

export function releaseBody(record) {
  const { android, ios, notes } = record;
  return [
    'Test builds of the phone app, made from `main`. They can break. The stable app is on [tobs.app](https://tobs.app).',
    '',
    `**${record.version}** · ${record.date} · commit ${record.commit}`,
    '',
    `- iOS build ${ios.number}: ${ios.done ? 'on TestFlight' : 'not delivered'}`,
    `- Android build ${android.number}: ${android.done ? 'on Play internal testing' : 'not delivered'}`,
    ...(android.apk
      ? [
          `- APK: [${android.apk.name}](${DOWNLOADS}/${android.apk.key}), SHA-256 \`${android.apk.sha256}\``,
          '',
          'The APK has the same signature as the Google Play copy, so either can update the other.',
        ]
      : []),
    '',
    notes.en,
    '',
    notes.zh,
    '',
  ].join('\n');
}

function githubRelease(tag) {
  try {
    return JSON.parse(
      run('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/releases/tags/${tag}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch (error) {
    if (String(error.stderr).includes('HTTP 404')) return undefined;
    throw error;
  }
}

function readRecords() {
  const release = githubRelease(RELEASE_TAG);
  if (!release) return { exists: false, records: [] };
  if (!release.assets.some((asset) => asset.name === 'nightly.json'))
    return { exists: true, records: [] };
  return {
    exists: true,
    records: JSON.parse(
      run('gh', ['release', 'download', RELEASE_TAG, '--pattern', 'nightly.json', '--output', '-']),
    ),
  };
}

function output(values) {
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
  console.log(text.trim());
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function plan([file]) {
  const missing = missingSettings(process.env);
  const { records } = readRecords();
  const last = records[0];
  const delivered = records.find((record) => record.ios?.done && record.android?.done);
  const green = JSON.parse(
    run('gh', [
      'api',
      `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/verify.yml/runs?branch=main&event=push&status=success&per_page=100`,
    ]),
  ).workflow_runs.map((entry) => entry.head_sha);
  const passed = newestGreen(
    lines(git('rev-list', '--first-parent', '--max-count=200', 'HEAD')),
    green,
  );
  const commit = passed && git('ls-tree', '--name-only', passed, RELEASE_FILE) ? passed : undefined;
  const paths = commit ? mobilePathsAt(commit) : MOBILE_PATHS;
  const decision = decide({
    missing,
    commit,
    last,
    behind: Boolean(last && commit && commit !== last.commit && isAncestor(commit, last.commit)),
    changed:
      last && commit
        ? lines(git('diff', '--name-only', last.commit, commit, '--', ...paths)).length
        : 0,
  });
  if (decision.publish) {
    const entries = changeEntries(delivered?.commit, commit, paths);
    writeJson(file, {
      run: process.env.GITHUB_RUN_NUMBER,
      date: new Date().toISOString().slice(0, 10),
      commit,
      version: JSON.parse(git('show', `${commit}:${RELEASE_FILE}`)).version,
      notes: { en: composeNotes(entries.en, 'en', 500), zh: composeNotes(entries.zh, 'zh', 500) },
    });
  }
  if (missing.length > 0) console.log(`::notice::Mobile nightly skipped, ${decision.reason}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${decision.publish ? `Building ${commit}` : 'Nothing to build'}: ${decision.reason}\n`,
    );
  output({ publish: decision.publish, commit: commit ?? '', configured: missing.length === 0 });
}

function builds([planFile, easFile]) {
  const planned = readJson(planFile);
  const built = storeBuilds(readJson(easFile), planned.version);
  writeJson(planFile, { ...planned, ...built });
  output({ ios: built.ios.buildId, android: built.android.buildId });
}

const play = () =>
  playClient({ token: process.env.GOOGLE_ACCESS_TOKEN, packageName: PACKAGE_NAME });
const appStore = () =>
  appStoreClient({
    appId: readJson(join(root, 'apps/mobile/eas.json')).submit['store-test'].ios.ascAppId,
    credentials: {
      keyId: process.env.ASC_API_KEY_ID,
      issuerId: process.env.ASC_API_ISSUER_ID,
      privateKey: process.env.ASC_API_PRIVATE_KEY,
    },
  });

async function submitted([platform, planFile]) {
  const planned = readJson(planFile);
  const present =
    platform === 'ios'
      ? await appStore().hasBuild({ version: planned.version, buildNumber: planned.ios.number })
      : await play().hasBundle(planned.android.number);
  output({ submitted: present });
}

async function testflight([planFile, resultFile]) {
  const { version, ios, notes } = readJson(planFile);
  const { review } = await appStore().distribute({
    version,
    buildNumber: ios.number,
    notes,
    groupName: 'Nightly',
  });
  if (review.startsWith('NOT_SUBMITTED'))
    console.log(`::warning::External TestFlight review: ${review.replaceAll('\n', ' ')}`);
  writeJson(resultFile, { ios: { ...ios, done: true, review } });
}

function buildTool(name) {
  const folder = join(process.env.ANDROID_HOME, 'build-tools');
  const latest = readdirSync(folder)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1);
  return join(folder, latest, name);
}

async function fetchApk(versionCode, folder, previousCertificate) {
  if (isWithdrawn(versionCode)) throw new Error(`Build ${versionCode} is withdrawn`);
  mkdirSync(folder, { recursive: true });
  const download = join(folder, 'universal.apk');
  const { certificate } = await play().downloadUniversalApk({ versionCode, output: download });
  if (previousCertificate && previousCertificate !== certificate)
    throw new Error('Play now signs with another key, so this APK cannot update installed copies');
  const actual = apkIdentity(
    run(buildTool('aapt2'), ['dump', 'badging', download]),
    run(buildTool('apksigner'), ['verify', '--print-certs', download]),
    run(buildTool('aapt2'), ['dump', 'xmltree', '--file', 'AndroidManifest.xml', download]),
  );
  assertApk(actual, { packageName: PACKAGE_NAME, versionCode, certificate });
  const name = `tobs-${actual.version}-${versionCode}.apk`;
  const file = join(folder, name);
  renameSync(download, file);
  return {
    ...actual,
    certificate,
    name,
    file,
    sha256: await fileSha256(file),
    size: statSync(file).size,
  };
}

function r2(args) {
  run('aws', ['s3', ...args, '--endpoint-url', R2_ENDPOINT], {
    env: {
      ...process.env,
      AWS_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
      AWS_DEFAULT_REGION: 'auto',
      AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
      AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
    },
  });
}

function upload(file, key, { immutable = false, downloadName } = {}) {
  r2([
    'cp',
    file,
    `s3://${BUCKET}/${key}`,
    '--no-progress',
    '--content-type',
    key.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/json',
    '--cache-control',
    immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    ...(downloadName ? ['--content-disposition', `attachment; filename="${downloadName}"`] : []),
  ]);
}

async function publishApk(apk, channel) {
  const { file, name } = apk;
  const folder = channel === 'stable' ? 'android' : 'android/nightly';
  const key = `${folder}/${name}`;
  const signer = `${file}.certificate.json`;
  writeJson(signer, { certificateSha256: apk.certificate });
  upload(signer, CERTIFICATE_KEY);
  upload(file, key, { immutable: true, downloadName: name });
  const response = await fetch(`${DOWNLOADS}/${key}`, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok) throw new Error(`${DOWNLOADS}/${key} answered ${response.status}`);
  const readback = `${file}.readback`;
  writeFileSync(readback, Buffer.from(await response.arrayBuffer()));
  if ((await fileSha256(readback)) !== apk.sha256)
    throw new Error('The public APK differs from the one Play generated');
  const pointer = `${file}.json`;
  writeJson(pointer, {
    version: apk.version,
    versionCode: apk.versionCode,
    url: `${DOWNLOADS}/${key}`,
    size: apk.size,
    sha256: apk.sha256,
    certificateSha256: apk.certificate,
  });
  upload(pointer, `${folder}/latest.json`);
  upload(file, `${folder}/${channel === 'stable' ? 'tobs' : 'tobs-nightly'}.apk`, {
    downloadName: name,
  });
  return { name, key, sha256: apk.sha256, size: apk.size, certificate: apk.certificate };
}

async function playInternal([planFile, resultFile]) {
  const { run: id, version, android, notes } = readJson(planFile);
  assertNewest(readRecords().records, id);
  await play().releaseToInternal({
    versionCode: android.number,
    name: `${version} (${android.number})`,
    notes,
  });
  writeJson(resultFile, { android: { ...android, done: true } });
}

async function nightlyApk([planFile, resultFile, folder]) {
  const { run: id, version, android } = readJson(planFile);
  const { records } = readRecords();
  assertNewest(records, id);
  const apk = await fetchApk(android.number, folder, await publishedCertificate());
  if (apk.version !== version) throw new Error(`APK is ${apk.version}, expected ${version}`);
  const published = await publishApk(apk, 'nightly');
  writeJson(resultFile, { android: { ...android, done: true, apk: published } });
}

async function publicJson(key) {
  const response = await fetch(`${DOWNLOADS}/${key}`, { cache: 'no-store' });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${key} answered ${response.status}`);
  return response.json();
}

async function publishedCertificate() {
  return (await publicJson(CERTIFICATE_KEY))?.certificateSha256;
}

async function servedName(path) {
  const response = await fetch(`${DOWNLOADS}/${path}`, { method: 'HEAD', cache: 'no-store' });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.headers.get('content-disposition') ?? undefined;
}

async function stableApk([folder]) {
  const versionCode = await play().productionVersionCode();
  if (!versionCode) {
    console.log('Play production has no completed release');
    return;
  }
  if (isWithdrawn(versionCode)) {
    console.log(
      `::notice::Play production build ${versionCode} is withdrawn, so it is not published`,
    );
    return;
  }
  const current = await publicJson('android/latest.json');
  const served = await servedName('android/tobs.apk');
  const { records } = readRecords();
  const source = records.find((entry) => entry.android?.number === versionCode);
  const tag = source && `mobile-v${source.version}`;
  const release = source && githubRelease(tag);
  const { download, github } = stableWork({ versionCode, current, served, source, release });
  if (!source)
    console.log(`::notice::Build ${versionCode} is not a recorded nightly, so no GitHub Release`);
  if (!download && !github) {
    console.log(`The stable APK already matches Play production ${versionCode}`);
    return;
  }
  const apk = await fetchApk(versionCode, folder, await publishedCertificate());
  if (download) await publishApk(apk, 'stable');
  if (!github) return;
  if (!release)
    run('gh', [
      'release',
      'create',
      tag,
      '--target',
      source.commit,
      '--latest=false',
      '--title',
      `Tobs for Android ${apk.version}`,
      '--notes',
      `The APK Google Play serves as version ${apk.version}, signed with the same key.\n\n与 Google Play 上的 ${apk.version} 相同，签名一致，可以互相覆盖安装。`,
    ]);
  run('gh', ['release', 'upload', tag, apk.file, '--clobber']);
}

function saveRecords(records, entry, folder) {
  const { exists } = readRecords();
  const newest = records[0].run === entry.run;
  const body = join(folder, 'body.md');
  writeFileSync(body, releaseBody(entry));
  if (!exists)
    run('gh', [
      'release',
      'create',
      RELEASE_TAG,
      '--prerelease',
      '--latest=false',
      '--target',
      entry.commit,
      '--title',
      'Tobs mobile nightly',
      '--notes-file',
      body,
    ]);
  if (entry.android.apk)
    run('gh', [
      'release',
      'upload',
      RELEASE_TAG,
      join(folder, entry.android.apk.name),
      '--clobber',
    ]);
  const expired = new Set(expiredApks(records));
  const hosted = new Set((githubRelease(RELEASE_TAG)?.assets ?? []).map((asset) => asset.name));
  for (const { android } of records)
    if (android?.apk && expired.has(android.apk.name)) {
      if (hosted.has(android.apk.name))
        run('gh', ['release', 'delete-asset', RELEASE_TAG, android.apk.name, '--yes']);
      r2(['rm', `s3://${BUCKET}/${android.apk.key}`]);
      delete android.apk;
    }
  const ledger = join(folder, 'nightly.json');
  writeJson(ledger, records);
  run('gh', ['release', 'upload', RELEASE_TAG, ledger, '--clobber']);
  if (exists && newest) {
    run('gh', [
      'api',
      '--method',
      'PATCH',
      `repos/${process.env.GITHUB_REPOSITORY}/git/refs/tags/${RELEASE_TAG}`,
      '-f',
      `sha=${entry.commit}`,
      '-F',
      'force=true',
    ]);
    run('gh', ['release', 'edit', RELEASE_TAG, '--notes-file', body]);
  }
}

function record([planFile, resultsFolder]) {
  const results = Object.assign(
    {},
    ...['ios.json', 'android.json']
      .filter((name) => readdirSync(resultsFolder).includes(name))
      .map((name) => readJson(join(resultsFolder, name))),
  );
  const entry = { ...readJson(planFile), ...results };
  if (isWithdrawn(entry.android.number)) delete entry.android.apk;
  saveRecords(appendRecord(readRecords().records, entry), entry, resultsFolder);
}

async function repairApk([folder]) {
  const { records } = readRecords();
  const [entry] = records;
  if (!entry?.android?.done || entry.android.apk || isWithdrawn(entry.android.number)) return;
  const current = await publicJson('android/nightly/latest.json');
  if (current?.versionCode > entry.android.number) return;
  const apk = await fetchApk(entry.android.number, folder, await publishedCertificate());
  entry.android.apk = await publishApk(apk, 'nightly');
  saveRecords(records, entry, folder);
}

const commands = {
  plan,
  builds,
  submitted,
  testflight,
  'play-internal': playInternal,
  'nightly-apk': nightlyApk,
  'stable-apk': stableApk,
  'repair-apk': repairApk,
  record,
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, ...args] = process.argv.slice(2);
  try {
    if (!commands[name]) throw new Error(`Unknown command: ${name}`);
    await commands[name](args);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
