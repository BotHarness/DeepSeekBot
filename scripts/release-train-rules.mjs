import semver from 'semver';

export const BRANCH_PREFIX = 'release-train/';
export const PENDING = 'fixed:pending-release';
export const IN_NIGHTLY = 'fixed:in-nightly';
export const RELEASED = 'released';
export const REGRESSION = 'regression';
export const BLOCKER = 'release-blocker';
export const STATUS = 'release-train';
const STATE_LABELS = [PENDING, IN_NIGHTLY, RELEASED];
export const isStateLabel = (label) => STATE_LABELS.includes(label);
const REPOSITORY = String.raw`(?:BotHarness\/(?:DeepSeekBot|BotHarness))`;
const CLOSING = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:${REPOSITORY}?#|https:\/\/github\.com\/${REPOSITORY}\/issues\/)(\d+)\b`,
  'giu',
);
const ISSUE_LINK = new RegExp(
  String.raw`^https:\/\/github\.com\/${REPOSITORY}\/issues\/(\d+)`,
  'iu',
);
const DESKTOP =
  /^(?:packages\/(?![^/]+\/test\/)|patches\/|deploy\/private-relay\/|scripts\/product-artifacts\.mjs$)/u;
const HOUR = 3_600_000;

export function closedIssues(body) {
  const text = (body ?? '')
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/(```|~~~)[\s\S]*?\1/gu, '')
    .replace(/`[^`\n]*`/gu, '');
  return [...new Set([...text.matchAll(CLOSING)].map((match) => Number(match[1])))];
}

export function linkedIssues(links) {
  return links.flatMap((link) => {
    const match = link.match(ISSUE_LINK);
    return match ? [Number(match[1])] : [];
  });
}

export function mergedPulls(log) {
  return log.split('\n').flatMap((line) => {
    const match = line.match(/^([0-9a-f]{40})\t(\S+)\tMerge pull request #(\d+) from /u);
    return match ? [{ commit: match[1], at: match[2], pull: Number(match[3]) }] : [];
  });
}

export function reach(files) {
  return {
    desktop: files.some((file) => DESKTOP.test(file)),
    phone: files.some((file) => file.startsWith('apps/mobile/')),
  };
}

export function issuesNamedBy(merge, pulls) {
  if (!merge.desktop) return [];
  return [
    ...closedIssues(pulls.get(merge.pull)?.body),
    ...merge.entries.flatMap(({ links }) => linkedIssues(links)),
  ];
}

export function fixesFrom({ merges, pulls, issues }) {
  const fixes = new Map();
  for (const merge of merges) {
    for (const number of issuesNamedBy(merge, pulls)) {
      const issue = issues.get(number);
      if (!issue || issue.pull_request || issue.state !== 'closed') continue;
      if (issue.state_reason === 'not_planned' || issue.state_reason === 'duplicate') continue;
      if (fixes.has(number)) continue;
      fixes.set(number, {
        issue: number,
        title: issue.title,
        labels: issue.labels.map(({ name }) => name),
        pull: merge.pull,
        commit: merge.commit,
        phone: merge.phone,
        visible: merge.entries.some(({ section }) => section === 'Fixed' || section === 'Security'),
      });
    }
  }
  return [...fixes.values()];
}

export function usableNightlies(metadata, stable) {
  const current = metadata['dist-tags'].nightly;
  if (!current) return [];
  return Object.entries(metadata.versions)
    .filter(
      ([version, manifest]) =>
        semver.prerelease(version)?.[0] === 'nightly' &&
        !manifest.deprecated &&
        semver.gt(version, stable) &&
        semver.lte(version, current),
    )
    .map(([version]) => ({ version, at: metadata.time[version] }))
    .sort((left, right) => semver.compare(left.version, right.version));
}

export function soaked(nightlies, soakHours, now) {
  return nightlies.findLast(({ at, commit }) => commit && now - Date.parse(at) >= soakHours * HOUR);
}

export function shipReason({ config, fixes, stableAt, now }) {
  const urgent = fixes.filter(({ labels }) =>
    labels.some((label) => config.urgentLabels.includes(label)),
  );
  if (urgent.length > 0)
    return `${urgent.map(({ issue }) => `#${issue}`).join(', ')} is severity major or higher`;
  const visible = fixes.filter((fix) => fix.visible);
  if (visible.length >= config.fixes) return `${visible.length} user-facing fixes are waiting`;
  const days = Math.floor((now - Date.parse(stableAt)) / (24 * HOUR));
  if (visible.length > 0 && days >= config.maxDays)
    return `${visible.length} user-facing fixes are waiting and the last stable is ${days} days old`;
  return undefined;
}

export function failingNightlies(runs) {
  const finished = runs.filter(({ conclusion }) =>
    ['success', 'failure', 'timed_out', 'startup_failure'].includes(conclusion),
  );
  const success = finished.findIndex(({ conclusion }) => conclusion === 'success');
  const failed = success < 0 ? finished : finished.slice(0, success);
  return failed.length >= 2
    ? { count: failed.length, first: failed.at(-1).id, url: failed[0].html_url }
    : undefined;
}

export function milestoneMove(milestones, stable) {
  const open = milestones
    .map(({ title, number }) => ({
      number,
      title,
      version: /^v(\d+\.\d+\.\d+)$/u.exec(title)?.[1],
    }))
    .filter(({ version }) => semver.valid(version));
  const from = open.find(({ version }) => version === stable);
  const [to] = open
    .filter(({ version }) => semver.gt(version, stable))
    .sort((left, right) => semver.compare(left.version, right.version));
  return from && to ? { from, to } : undefined;
}

export function nightlyMentions(body, versions) {
  const mentioned = (body ?? '').match(/\d+\.\d+\.\d+-nightly\.\d{8}\.\d+/gu) ?? [];
  return [...new Set(mentioned)].filter((version) => versions.includes(version));
}

export function regressionsToMark({ issues, versions, since }) {
  const marks = [];
  for (const issue of issues) {
    if (issue.pull_request || issue.state !== 'open') continue;
    const labels = issue.labels.map(({ name }) => name);
    if (labels.includes(STATUS)) continue;
    const marked = labels.includes(REGRESSION);
    const fixed = labels.filter((label) => label === IN_NIGHTLY || label === RELEASED);
    if (fixed.length > 0) {
      marks.push({ issue: issue.number, reason: 'reopened', remove: fixed, marked });
      continue;
    }
    if (marked) continue;
    const report = !labels.some(
      (label) => label.startsWith('scope:') || label === 'enhancement' || label === 'question',
    );
    if (report && Date.parse(issue.created_at) >= Date.parse(since)) {
      const [version] = nightlyMentions(issue.body, versions);
      if (version)
        marks.push({ issue: issue.number, reason: `reported on ${version}`, remove: [] });
    }
  }
  return marks;
}

export function writeBackFor(fix, { nightlies, stable }) {
  let label = PENDING;
  let comment;
  const phone = fix.phone
    ? ' The phone app ships separately; this covers the computer side only. 手机端单独发布，这里只包含电脑端。'
    : '';
  if (stable?.commits.has(fix.commit)) {
    label = RELEASED;
    comment = `<!-- release-train:${stable.version} -->\nReleased in **Tobs ${stable.version}** (fix: #${fix.pull}).${phone}\n\n已在 **Tobs ${stable.version}** 中发布。`;
  } else {
    const nightly = nightlies.find(({ commits }) => commits.has(fix.commit));
    if (nightly) {
      label = IN_NIGHTLY;
      comment = `<!-- release-train:nightly:${fix.commit} -->\nThe fix (#${fix.pull}) is in nightly **${nightly.version}**. To try it, choose Nightly under Bot settings → About → Update channel. It reaches the stable version after it has run in nightly.${phone}\n\n修复已进入 nightly **${nightly.version}**，想先用可以在「Bot 设置 → 关于 → 更新通道」选 Nightly。它在 nightly 中运行一段时间后进入稳定版。`;
    }
  }
  const remove = STATE_LABELS.filter((name) => name !== label && fix.labels.includes(name));
  if (fix.labels.includes(label) && remove.length === 0) return undefined;
  return { issue: fix.issue, label, remove, comment };
}

const wait = (reason) => ({ action: 'none', reason });
export const heldForVain = (sections) =>
  sections.filter((name) => ['Breaking Changes', 'Removed'].includes(name));
export const isMinor = (version) => semver.patch(version) === 0;

function continueRelease({ release, regressions, blockers, reviewed }) {
  const { version, pull } = release;
  if (release.tagged) {
    if (release.run?.status === 'waiting')
      return {
        action: 'none',
        approval: true,
        reason: `${version} waits for approval: ${release.run.url}`,
      };
    if (release.run?.status === 'completed' && release.run.conclusion !== 'success')
      return wait(
        `the npm release run for ${version} ended with ${release.run.conclusion}: ${release.run.url}`,
      );
    return wait(`${version} is tagged and its npm release run has not finished`);
  }
  if (!release.untouched)
    return wait(
      `the release branch for ${version} is not exactly what the train prepares, or its nightly was withdrawn; finish it by hand or close its PR`,
    );
  if (regressions.length > 0 || blockers.length > 0)
    return wait(`${version} is held by ${list([...regressions, ...blockers])}`);
  if (!reviewed)
    return wait(
      'no required reviewer can be confirmed on the npm-release environment, so a tag might publish without approval',
    );
  if (pull?.draft) return wait(`#${pull.number} is a draft`);
  const missing = release.gates.filter(({ state }) => state === 'missing');
  const dispatch = pull ? missing.filter(({ workflow }) => workflow) : [];
  if (dispatch.length > 0)
    return {
      action: 'dispatch',
      workflows: dispatch.map(({ workflow }) => workflow),
      reason: `start ${dispatch.map(({ name }) => name).join(', ')} for ${version}`,
    };
  const failed = release.gates.filter(({ state }) => state === 'failed');
  if (failed.length > 0)
    return wait(
      `${version} is blocked by ${failed.map(({ name, url }) => `${name} (${url})`).join(', ')}`,
    );
  const pending = release.gates.filter(({ state }) => state !== 'passed');
  if (pending.length > 0)
    return wait(`${version} waits for ${pending.map(({ name }) => name).join(', ')}`);
  if (release.merged)
    return { action: 'tag', reason: `${version} is merged and every gate passed on it` };
  if (pull.mergeable === false) return wait(`#${pull.number} conflicts with main`);
  if (isMinor(version))
    return {
      ...wait(
        `${version} has new features and every gate passed; Vain confirms it by merging #${pull.number} with a merge commit`,
      ),
      confirm: true,
    };
  return { action: 'merge', reason: `every gate passed for ${version}` };
}

const list = (issues) => issues.map((number) => `#${number}`).join(', ');

export function decide(facts) {
  const { config, stable, regressions, blockers, candidate } = facts;
  if (facts.paused) return wait('RELEASE_TRAIN is paused');
  if (semver.lt(stable.version, config.after))
    return wait(`${config.after} is released by hand; the train starts once it is the npm latest`);
  if (facts.release) return continueRelease(facts);
  if (!candidate) return wait(`no nightly has been out for ${config.soakHours} hours yet`);
  if (candidate.fixes.length === 0)
    return wait(`the soaked nightly ${candidate.nightly} holds no fix that stable lacks`);
  const ship = shipReason({
    config,
    fixes: candidate.fixes,
    stableAt: stable.at,
    now: facts.now,
  });
  if (!ship)
    return wait(`${candidate.fixes.length} fixes have soaked, below the threshold for a release`);
  const larger = heldForVain(candidate.sections);
  if (larger.length > 0)
    return wait(
      `the soaked commit has ${larger.join(' and ')} entries, so Vain decides when and how to release it`,
    );
  if (candidate.entries === 0)
    return wait('the soaked commit has no Unreleased entry; add a change fragment for the fix');
  if (regressions.length > 0 || blockers.length > 0)
    return wait(`the next release is held by ${list([...regressions, ...blockers])}`);
  if (candidate.rejected)
    return wait(
      `#${candidate.rejected} was closed without merging; the train tries again with a newer soaked nightly`,
    );
  if (candidate.taken)
    return wait(
      `the branch ${BRANCH_PREFIX}v${candidate.version} holds work the train did not make; delete or rename it`,
    );
  return { action: 'open', reason: ship };
}

export function archiveUnreleased(markdown, { version, date, summary }) {
  const heading = '## [Unreleased]\n';
  const start = markdown.indexOf(heading);
  if (start < 0) throw new Error('The ledger has no Unreleased section');
  const bodyStart = start + heading.length;
  const next = markdown.indexOf('\n## ', bodyStart);
  const end = next < 0 ? markdown.length : next + 1;
  const body = markdown.slice(bodyStart, end);
  const sections = body.indexOf('\n### ');
  if (sections < 0) throw new Error('Unreleased holds no entries');
  return `${markdown.slice(0, bodyStart)}${body.slice(0, sections + 1)}## [${version}] - ${date}\n\n${summary}\n\n${body.slice(sections + 1)}${markdown.slice(end)}`;
}

export function releaseSummary(version, previous, count) {
  return {
    english: `Tobs ${version} includes ${count} ${count === 1 ? 'change' : 'changes'} made since ${previous}.`,
    chinese: `Tobs ${version} 包含 ${previous} 之后的 ${count} 项改动。`,
  };
}
