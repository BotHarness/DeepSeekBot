#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import semver from 'semver';

import { NIGHTLY_PACKAGE, nightlyBase, provenanceCommit } from './nightly-version.mjs';
import { FOLLOW_UP_PREFIX, followUpFor } from './release-follow-up.mjs';
import {
  composeReleaseLedgerPair,
  parseChangeFragment,
  parseReleaseLedger,
  validateReleaseLedgerPair,
} from './release-ledger.mjs';
import {
  archiveUnreleased,
  BLOCKER,
  BRANCH_PREFIX,
  decide,
  failingNightlies,
  fixesFrom,
  heldForVain,
  isMinor,
  isStateLabel,
  issuesNamedBy,
  IN_NIGHTLY,
  mergedPulls,
  milestoneMove,
  PENDING,
  reach,
  REGRESSION,
  regressionsToMark,
  RELEASED,
  releaseSummary,
  soaked,
  STATUS,
  usableNightlies,
  writeBackFor,
} from './release-train-rules.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const repository = process.env.GITHUB_REPOSITORY ?? 'BotHarness/DeepSeekBot';
const api = `${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repository}`;
const LEDGERS = ['CHANGELOG.md', 'CHANGELOG.zh.md'];
const STATUS_MARKER = '<!-- release-train:status -->';
const LABELS = {
  [PENDING]: 'The fix is on main and in no published build yet',
  [IN_NIGHTLY]: 'A published nightly contains the fix',
  [RELEASED]: 'A stable release contains the fix',
  [REGRESSION]: 'Broken again, or broken in a nightly; holds the next patch release',
  [BLOCKER]: 'The release train waits for this issue',
  [STATUS]: 'Status of the automatic patch releases',
};

function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    shell: false,
    windowsHide: true,
    ...options,
  });
}

const lines = (text) => text.split('\n').filter(Boolean);

async function github(path, method = 'GET', body) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok)
    throw Object.assign(
      new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`),
      { status: response.status },
    );
  return response.status === 204 ? undefined : response.json();
}

async function pages(path, keepGoing = () => true) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const batch = await github(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100 || !keepGoing(batch)) return all;
  }
}

async function registry(path) {
  const response = await fetch(`https://registry.npmjs.org/${path}`);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${path}`);
  return response.json();
}

export function ledgerAt(commit) {
  const show = (path) => git(['show', `${commit}:${path}`]);
  const fragments = lines(git(['ls-tree', '-r', '--name-only', commit, 'changes/'])).filter(
    (path) => path.endsWith('.md') && path !== 'changes/README.md',
  );
  const parsed = fragments.map((path) => parseChangeFragment(show(path), path));
  const errors = parsed.flatMap((fragment) => fragment.errors);
  if (errors.length > 0) throw new Error(`${errors[0].source}: ${errors[0].message}`);
  const composed = composeReleaseLedgerPair(show(LEDGERS[0]), show(LEDGERS[1]), parsed);
  const sections = parseReleaseLedger(composed.english).releases[0].sections.filter(
    ({ entries }) => entries.length > 0,
  );
  return {
    ...composed,
    fragments,
    sections: sections.map(({ name }) => name),
    entries: sections.reduce((count, { entries }) => count + entries.length, 0),
  };
}

function describeMerge(merge) {
  const files = lines(git(['diff', '--name-only', `${merge.commit}^1`, merge.commit]));
  const added = lines(
    git([
      'diff',
      '--name-only',
      '--diff-filter=A',
      `${merge.commit}^1`,
      merge.commit,
      '--',
      'changes/',
    ]),
  );
  return {
    ...merge,
    ...reach(files),
    entries: added.flatMap((path) => {
      const { section, english } = parseChangeFragment(
        git(['show', `${merge.commit}:${path}`]),
        path,
      );
      return english.map(({ links }) => ({ section, links }));
    }),
  };
}

export function trainCommit(ref, version, base) {
  const [commit] = lines(
    git(['log', '--format=%H', '-1', `--grep=^Release-Train: ${version}$`, `${base}..${ref}`]),
  );
  return commit;
}

export function archivedFrom(commit, { version, stable }) {
  const log = (format) => git(['log', '-1', `--format=${format}`, commit]).trim();
  const trailer = (key) => log(`%(trailers:key=${key},valueonly)`);
  const source = trailer('Soaked-Commit');
  const soakHours = Number(trailer('Soak-Hours') || Number.NaN);
  if (!source || log('%P') !== source || trailer('Release-Train') !== version) return undefined;
  if (!(soakHours >= 0)) return undefined;
  const show = (path) => git(['show', `${commit}:${path}`]);
  const ledger = ledgerAt(source);
  if (nightlyBase(stable, ledger.sections) !== version) return undefined;
  if (heldForVain(ledger.sections).length > 0) return undefined;
  const changed = lines(git(['diff', '--no-renames', '--name-status', source, commit]));
  const expected = [
    ...LEDGERS.map((path) => `M\t${path}`),
    ...ledger.fragments.map((path) => `D\t${path}`),
  ];
  if (changed.toSorted().join('\n') !== expected.toSorted().join('\n')) return undefined;
  const heading = `## [${version}] - `;
  const date = lines(show(LEDGERS[0]))
    .find((line) => line.startsWith(heading))
    ?.slice(heading.length);
  if (!date) return undefined;
  const files = releaseFiles({ version, ledger, entries: ledger.entries }, stable, date);
  if (Object.entries(files).some(([path, content]) => show(path) !== content)) return undefined;
  return { source, soakHours };
}

export function isUntouched(commit, { version, stable, nightlies, now }) {
  const archive = archivedFrom(commit, { version, stable });
  if (!archive) return false;
  const published = nightlies.filter((nightly) => nightly.commit === archive.source);
  return Boolean(soaked(published, archive.soakHours, now));
}

function openedByTrain(pull) {
  if (pull.base.ref !== 'main' || pull.head.repo?.full_name !== repository) return false;
  if (!pull.head.ref.startsWith(BRANCH_PREFIX)) return false;
  const slug = process.env.APP_SLUG;
  return slug ? pull.user.login === `${slug}[bot]` : pull.user.type === 'Bot';
}

function gateState(run) {
  if (!run) return 'missing';
  if (run.status !== 'completed') return 'pending';
  return run.conclusion === 'success' ? 'passed' : 'failed';
}

async function gatesFor(commit, { gates: workflows }) {
  const { check_runs: checks } = await github(
    `/commits/${commit}/check-runs?check_name=required&filter=latest`,
  );
  const required = checks.find(({ app }) => app.slug === 'github-actions');
  const gates = [{ name: 'verify', state: gateState(required), url: required?.html_url }];
  for (const workflow of workflows) {
    const { workflow_runs: runs } = await github(
      `/actions/workflows/${workflow}/runs?head_sha=${commit}&event=workflow_dispatch&per_page=1`,
    );
    const [run] = runs;
    gates.push({ name: workflow, workflow, state: gateState(run), url: run?.html_url });
  }
  return gates;
}

async function publishRun(commit) {
  const { workflow_runs: runs } = await github(
    `/actions/workflows/npm-release.yml/runs?head_sha=${commit}&per_page=1`,
  );
  const [run] = runs;
  return run && { status: run.status, conclusion: run.conclusion, url: run.html_url };
}

async function releaseInProgress({ stable, config, openPulls, nightlies, now }) {
  const tag = lines(git(['tag', '--list', 'v*']))
    .map((name) => name.slice(1))
    .filter((version) => semver.valid(version) && !semver.prerelease(version))
    .filter((version) => semver.gte(version, stable.version))
    .sort(semver.rcompare)[0];
  if (tag) {
    const commit = git(['rev-list', '-1', `v${tag}`]).trim();
    const run = await publishRun(commit);
    if (tag !== stable.version || (run && run.conclusion !== 'success'))
      return { version: tag, tagged: true, commit, run };
  }
  const untouched = (commit, version) =>
    isUntouched(commit, { version, stable: stable.version, nightlies, now });
  const pull = openPulls.find(
    ({ head }) => head.ref.startsWith(BRANCH_PREFIX) && head.repo?.full_name === repository,
  );
  if (pull) {
    git(['fetch', '--no-tags', '--quiet', 'origin', pull.head.sha]);
    const { mergeable } = await github(`/pulls/${pull.number}`);
    const version = pull.head.ref.slice(`${BRANCH_PREFIX}v`.length);
    return {
      version,
      commit: pull.head.sha,
      untouched: openedByTrain(pull) && untouched(pull.head.sha, version),
      pull: { number: pull.number, draft: pull.draft, mergeable },
      gates: await gatesFor(pull.head.sha, config),
    };
  }
  const [landing] = ['patch', 'minor']
    .map((part) => semver.inc(stable.version, part))
    .map((version) => ({
      version,
      merged: trainCommit('origin/main', version, `v${stable.version}`),
    }))
    .filter(({ merged }) => merged);
  if (!landing) return undefined;
  const { version, merged } = landing;
  const landed = await github(`/commits/${merged}/pulls`);
  return {
    version,
    merged: true,
    commit: merged,
    untouched:
      landed.some(
        (candidate) =>
          candidate.merged_at && candidate.head.sha === merged && openedByTrain(candidate),
      ) && untouched(merged, version),
    gates: await gatesFor(merged, config),
  };
}

function branchTip(version) {
  const ref = `refs/heads/${BRANCH_PREFIX}v${version}`;
  const tip = git(['ls-remote', 'origin', ref]).split('\t')[0];
  if (tip) git(['fetch', '--no-tags', '--quiet', 'origin', tip]);
  return tip;
}

async function hasReviewer() {
  try {
    const { protection_rules: rules } = await github('/environments/npm-release');
    return rules.some(
      ({ type, reviewers }) => type === 'required_reviewers' && reviewers?.length > 0,
    );
  } catch (error) {
    if (error.status === 403 || error.status === 404) return false;
    throw error;
  }
}

async function wasRegression(issue) {
  const events = await pages(`/issues/${issue}/events`);
  return events.some(({ event, label }) => event === 'unlabeled' && label?.name === REGRESSION);
}

async function issueOrNothing(number) {
  try {
    return await github(`/issues/${number}`);
  } catch (error) {
    if (error.status === 404 || error.status === 410) return undefined;
    throw error;
  }
}

async function followUp(stable) {
  const { version: installed } = JSON.parse(
    readFileSync(resolve(root, 'scripts/install-release.json'), 'utf8'),
  );
  const head = `${repository.split('/')[0]}:${FOLLOW_UP_PREFIX}v${stable}`;
  const pulls = semver.gt(stable, installed)
    ? await github(`/pulls?state=all&head=${encodeURIComponent(head)}`)
    : [];
  return followUpFor({ stable, installed, pulls });
}

async function nightlyFailures() {
  const { workflow_runs: runs } = await github(
    '/actions/workflows/npm-nightly.yml/runs?branch=main&status=completed&per_page=100',
  );
  return failingNightlies(runs);
}

async function gather(config) {
  const metadata = await registry(encodeURIComponent(NIGHTLY_PACKAGE));
  const stable = { version: metadata['dist-tags'].latest };
  stable.at = metadata.time[stable.version];
  const facts = { config, stable, paused: process.env.RELEASE_TRAIN === 'paused', now: Date.now() };
  if (facts.paused || semver.lt(stable.version, config.after))
    return { ...facts, fixes: [], nightlies: [], marks: [], regressions: [], blockers: [] };

  const previous = Object.keys(metadata.versions)
    .filter((version) => !semver.prerelease(version) && semver.lt(version, stable.version))
    .sort(semver.rcompare)[0];
  const base = `v${semver.gt(stable.version, config.after) ? previous : stable.version}`;
  stable.commits = new Set(lines(git(['rev-list', `${base}..v${stable.version}`])));
  const nightlies = [];
  for (const nightly of usableNightlies(metadata, stable.version)) {
    const commit = provenanceCommit(
      await registry(
        `-/npm/v1/attestations/${encodeURIComponent(NIGHTLY_PACKAGE)}@${nightly.version}`,
      ),
    );
    if (!commit) continue;
    const commits = new Set(lines(git(['rev-list', `${base}..${commit}`])));
    nightlies.push({ ...nightly, commit, commits });
  }

  const merges = mergedPulls(
    git(['log', '--merges', '--format=%H%x09%cI%x09%s', `${base}..origin/main`]),
  ).map(describeMerge);
  const since = new Date(
    Math.min(...merges.map(({ at }) => Date.parse(at)), Date.parse(stable.at)),
  ).toISOString();
  const recent = (batch) => batch.at(-1).updated_at >= since;
  const [closedPulls, openPulls, issues, regressing, blocking] = await Promise.all([
    pages('/pulls?state=closed&sort=updated&direction=desc', recent),
    pages('/pulls?state=open'),
    pages(`/issues?state=all&since=${since}`),
    pages(`/issues?state=open&labels=${REGRESSION}`),
    pages(`/issues?state=open&labels=${BLOCKER}`),
  ]);
  const pulls = new Map(closedPulls.map((pull) => [pull.number, pull]));
  const known = new Map(issues.map((issue) => [issue.number, issue]));
  for (const number of new Set(merges.flatMap((merge) => issuesNamedBy(merge, pulls))))
    if (!known.has(number)) known.set(number, await issueOrNothing(number));
  const fixes = fixesFrom({ merges, pulls, issues: known });
  const marks = [];
  for (const mark of regressionsToMark({
    issues,
    versions: nightlies.map(({ version }) => version),
    since,
  }))
    if (mark.marked || !(await wasRegression(mark.issue))) marks.push(mark);
  facts.release = await releaseInProgress({
    stable,
    config,
    openPulls,
    nightlies,
    now: facts.now,
  });
  facts.reviewed = facts.release ? await hasReviewer() : undefined;
  const soak = Number(process.env.SOAK_HOURS || config.soakHours);
  if (!Number.isFinite(soak) || soak < 0)
    throw new Error(`SOAK_HOURS must be 0 or more, got ${soak}`);
  facts.config = { ...config, soakHours: soak };
  const nightly = soaked(nightlies, soak, facts.now);
  if (nightly) {
    const ledger = ledgerAt(nightly.commit);
    const version = nightlyBase(stable.version, ledger.sections);
    const tip = branchTip(version);
    facts.candidate = {
      tip,
      taken: Boolean(tip) && !archivedFrom(tip, { version, stable: stable.version }),
      nightly: nightly.version,
      commit: nightly.commit,
      version,
      ledger,
      sections: ledger.sections,
      entries: ledger.entries,
      fixes: fixes.filter(
        ({ commit }) => nightly.commits.has(commit) && !stable.commits.has(commit),
      ),
      rejected: closedPulls.find(
        ({ merged_at: mergedAt, head, body }) =>
          !mergedAt &&
          head.ref === `${BRANCH_PREFIX}v${version}` &&
          head.repo?.full_name === repository &&
          body?.includes(nightly.commit),
      )?.number,
    };
  }
  return {
    ...facts,
    followUp: await followUp(stable.version),
    failing: await nightlyFailures(),
    move: milestoneMove(await pages('/milestones?state=open'), stable.version),
    fixes,
    nightlies,
    marks,
    regressions: [
      ...new Set([...regressing.map(({ number }) => number), ...marks.map(({ issue }) => issue)]),
    ],
    blockers: blocking.map(({ number }) => number),
  };
}

async function ensureLabels() {
  const existing = new Set((await pages('/labels')).map(({ name }) => name));
  for (const [name, description] of Object.entries(LABELS))
    if (!existing.has(name))
      await github('/labels', 'POST', { name, description, color: 'BFD4F2' });
}

async function removeLabels(issue, names) {
  for (const name of names) {
    try {
      await github(`/issues/${issue}/labels/${encodeURIComponent(name)}`, 'DELETE');
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

async function commentOnce(issue, body) {
  const [marker] = body.split('\n');
  const comments = await pages(`/issues/${issue}/comments`);
  if (comments.some((comment) => comment.body?.startsWith(marker))) return;
  await github(`/issues/${issue}/comments`, 'POST', { body });
}

function statusBody(facts, decision, writeBacks) {
  const count = (label) =>
    facts.fixes.filter(
      (fix) => (writeBackFor(fix, facts)?.label ?? fix.labels.find(isStateLabel)) === label,
    ).length;
  const { candidate, nightlies, stable } = facts;
  return [
    STATUS_MARKER,
    `**${decision.action === 'none' ? 'Waiting' : 'Next step'}:** ${decision.reason}.`,
    '',
    '| | |',
    '| --- | --- |',
    `| Stable | ${stable.version} (${stable.at.slice(0, 10)}) |`,
    `| Newest nightly | ${nightlies.at(-1)?.version ?? 'none'} |`,
    `| Soaked for ${facts.config.soakHours} h | ${candidate ? `${candidate.nightly} (${candidate.commit.slice(0, 9)}), ${candidate.fixes.length} fixes not in stable` : 'none'} |`,
    `| Merged, in no build yet | ${count(PENDING)} |`,
    `| In nightly | ${count(IN_NIGHTLY)} |`,
    `| Open regressions | ${facts.regressions.map((number) => `#${number}`).join(', ') || 'none'} |`,
    `| Release blockers | ${facts.blockers.map((number) => `#${number}`).join(', ') || 'none'} |`,
    ...(facts.failing
      ? [`| Nightly | the last ${facts.failing.count} runs failed: ${facts.failing.url} |`]
      : []),
    ...(facts.followUp
      ? [
          `| Install guides for ${facts.followUp.version} | ${facts.followUp.pull ? `#${facts.followUp.pull.number}` : 'to prepare'} |`,
        ]
      : []),
    ...(facts.appReady
      ? []
      : [
          '',
          'The release train App is not set up, so the train reports but does not open releases.',
        ]),
    ...(writeBacks > facts.config.writeBacksPerRun
      ? [
          '',
          `${writeBacks - facts.config.writeBacksPerRun} issue updates are left for the next run.`,
        ]
      : []),
    '',
    `Updated ${new Date(facts.now).toISOString().slice(0, 16)}Z by the [release train](https://github.com/${repository}/blob/main/docs/agents/release-train.md). Set the repository variable \`RELEASE_TRAIN\` to \`paused\` to stop it.`,
  ].join('\n');
}

async function moveMilestone({ from, to }) {
  const waiting = async () =>
    (await pages(`/issues?state=open&milestone=${from.number}`)).filter(
      (issue) => !issue.pull_request,
    );
  for (const { number } of await waiting())
    await github(`/issues/${number}`, 'PATCH', { milestone: to.number });
  if ((await waiting()).length === 0)
    await github(`/milestones/${from.number}`, 'PATCH', { state: 'closed' });
}

async function updateStatus(facts, decision, writeBacks) {
  const body = statusBody(facts, decision, writeBacks);
  const candidates = await pages(`/issues?state=open&labels=${STATUS}`);
  const existing = candidates.find((issue) => issue.body?.startsWith(STATUS_MARKER));
  if (existing) await github(`/issues/${existing.number}`, 'PATCH', { body });
  const issue =
    existing ??
    (await github('/issues', 'POST', {
      title: 'Release train status',
      body,
      labels: [STATUS, 'feature:release'],
    }));
  if (facts.failing)
    await commentOnce(
      issue.number,
      `<!-- release-train:nightly-failing:${facts.failing.first} -->\nThe nightly failed ${facts.failing.count} times in a row, so no new fixes can start their 48 hours: ${facts.failing.url}`,
    );
  if (decision.approval)
    await commentOnce(
      issue.number,
      `<!-- release-train:approval:${facts.release.version} -->\nTobs ${facts.release.version} passed its gates and waits for approval: ${facts.release.run.url}`,
    );
  if (decision.confirm)
    await commentOnce(
      issue.number,
      `<!-- release-train:confirm:${facts.release.version}:${facts.release.commit} -->\nTobs ${facts.release.version} has new features and passed its gates. To release it, Vain merges #${facts.release.pull.number} with a merge commit.`,
    );
}

async function observe({ dryRun }) {
  const facts = await gather(
    JSON.parse(readFileSync(resolve(root, 'scripts/release-train.json'), 'utf8')),
  );
  facts.appReady = Boolean(process.env.RELEASE_TRAIN_CLIENT_ID);
  if (!dryRun) await ensureLabels();
  for (const mark of facts.marks) {
    console.log(`regression: #${mark.issue} ${mark.reason}`);
    if (dryRun) continue;
    await github(`/issues/${mark.issue}/labels`, 'POST', { labels: [REGRESSION] });
    await removeLabels(mark.issue, mark.remove);
  }
  const writeBacks = facts.fixes.map((fix) => writeBackFor(fix, facts)).filter(Boolean);
  for (const { issue, label, remove, comment } of writeBacks.slice(
    0,
    facts.config.writeBacksPerRun,
  )) {
    console.log(`write back: #${issue} ${label}`);
    if (dryRun) continue;
    if (comment) await commentOnce(issue, comment);
    await github(`/issues/${issue}/labels`, 'POST', { labels: [label] });
    await removeLabels(issue, remove);
  }
  if (facts.move) {
    console.log(`milestone: ${facts.move.from.title} to ${facts.move.to.title}`);
    if (!dryRun) await moveMilestone(facts.move);
  }
  const decision = decide(facts);
  console.log(`${decision.action}: ${decision.reason}`);
  if (dryRun) console.log(statusBody(facts, decision, writeBacks.length));
  else await updateStatus(facts, decision, writeBacks.length);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `action=${facts.appReady ? decision.action : 'none'}\nfollow_up=${facts.appReady && facts.followUp && !facts.followUp.pull ? facts.followUp.version : ''}\n`,
    );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${decision.action}: ${decision.reason}\n`);
}

export function releaseFiles(candidate, stable, date) {
  const summary = releaseSummary(candidate.version, stable, candidate.entries);
  const archive = (markdown, language) =>
    archiveUnreleased(markdown, { version: candidate.version, date, summary: summary[language] });
  const english = archive(candidate.ledger.english, 'english');
  const chinese = archive(candidate.ledger.chinese, 'chinese');
  const errors = validateReleaseLedgerPair(english, chinese);
  if (errors.length > 0) throw new Error(`${errors[0].source}: ${errors[0].message}`);
  return { 'CHANGELOG.md': english, 'CHANGELOG.zh.md': chinese };
}

export function commitRelease({ candidate, stable, config, now }) {
  const files = releaseFiles(candidate, stable.version, new Date(now).toISOString().slice(0, 10));
  const scratch = mkdtempSync(join(tmpdir(), 'release-train-'));
  const tree = join(scratch, 'source');
  const inTree = (args) => git(args, { cwd: tree });
  git(['worktree', 'add', '--detach', '--quiet', tree, candidate.commit]);
  try {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(tree, path), content);
    if (candidate.ledger.fragments.length > 0)
      inTree(['rm', '--quiet', '--', ...candidate.ledger.fragments]);
    inTree(['add', '--', ...LEDGERS]);
    inTree([
      'commit',
      '--quiet',
      '--no-verify',
      '-m',
      `chore(release): Tobs ${candidate.version}`,
      '-m',
      `Release-Train: ${candidate.version}\nSoaked-Commit: ${candidate.commit}\nSoak-Hours: ${config.soakHours}`,
    ]);
    return inTree(['rev-parse', 'HEAD']).trim();
  } finally {
    git(['worktree', 'remove', '--force', tree]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function pullBody(facts, reason) {
  const { candidate, stable, config } = facts;
  const features = parseReleaseLedger(candidate.ledger.english)
    .releases[0].sections.filter(({ name }) => name === 'Added')
    .flatMap(({ entries }) => entries);
  const gates = `verify, ${config.gates.join(' and ')}`;
  return [
    `Tobs ${candidate.version}, prepared by the release train because ${reason}.`,
    '',
    `- Source: \`${candidate.commit}\`, published as nightly ${candidate.nightly} at least ${config.soakHours} hours ago. Later commits on main are not in this release.`,
    isMinor(candidate.version)
      ? `- This branch only archives the Release Ledger. This release has new features, so the train does not merge it: once ${gates} pass on this commit, Vain merges this PR with a merge commit, or an agent does after Vain approves in chat. The train then tags the commit.`
      : `- This branch only archives the Release Ledger. The train merges it when ${gates} pass on this commit, then tags the commit.`,
    '- Publishing to npm still needs an approval in the `npm-release` environment.',
    '- To stop this release, convert the PR to a draft. To skip this commit, close the PR.',
    ...(features.length > 0
      ? ['', '## New features', '', ...features.map(({ text }) => `- ${text}`)]
      : []),
    '',
    `## Fixed since ${stable.version}`,
    '',
    ...candidate.fixes.map(({ issue, pull }) => `- #${issue} (#${pull})`),
  ].join('\n');
}

async function act() {
  const facts = await gather(
    JSON.parse(readFileSync(resolve(root, 'scripts/release-train.json'), 'utf8')),
  );
  const decision = decide(facts);
  console.log(`${decision.action}: ${decision.reason}`);
  const { release, candidate } = facts;
  const dispatch = async (version, workflows) => {
    for (const workflow of workflows)
      await github(`/actions/workflows/${workflow}/dispatches`, 'POST', {
        ref: `${BRANCH_PREFIX}v${version}`,
      });
  };
  const tag = () => {
    git(['fetch', '--quiet', '--tags', 'origin', 'main']);
    git(['merge-base', '--is-ancestor', release.commit, 'origin/main']);
    git(['tag', '-a', `v${release.version}`, '-m', `Tobs ${release.version}`, release.commit]);
    git(['push', 'origin', `refs/tags/v${release.version}`]);
  };
  if (decision.action === 'open') {
    const branch = `${BRANCH_PREFIX}v${candidate.version}`;
    const commit = commitRelease(facts);
    git([
      'push',
      `--force-with-lease=refs/heads/${branch}:${candidate.tip}`,
      'origin',
      `${commit}:refs/heads/${branch}`,
    ]);
    const pull = await github('/pulls', 'POST', {
      title: `chore(release): Tobs ${candidate.version}`,
      head: branch,
      base: 'main',
      body: pullBody(facts, decision.reason),
    });
    console.log(`Opened ${pull.html_url}`);
    await dispatch(candidate.version, facts.config.gates);
  } else if (decision.action === 'dispatch') await dispatch(release.version, decision.workflows);
  else if (decision.action === 'merge') {
    await github(`/pulls/${release.pull.number}/merge`, 'PUT', {
      sha: release.commit,
      merge_method: 'merge',
    });
    tag();
  } else if (decision.action === 'tag') tag();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, flag] = process.argv.slice(2);
  const run = { observe: () => observe({ dryRun: flag === '--dry-run' }), act }[command];
  if (!run) {
    console.error('Usage: release-train.mjs observe [--dry-run] | act');
    process.exitCode = 1;
  } else
    run().catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
