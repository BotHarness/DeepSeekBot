import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { validateReleaseLedgerPair } from '../release-ledger.mjs';
import { archivedFrom, isUntouched, ledgerAt, pullBody, releaseFiles } from '../release-train.mjs';
import {
  archiveUnreleased,
  closedIssues,
  decide,
  failingNightlies,
  fixesFrom,
  mergedPulls,
  milestoneMove,
  reach,
  regressionsToMark,
  releaseSummary,
  shipReason,
  soaked,
  usableNightlies,
  writeBackFor,
} from '../release-train-rules.mjs';

const config = JSON.parse(readFileSync(new URL('../release-train.json', import.meta.url), 'utf8'));
const now = Date.parse('2027-01-10T00:00:00Z');
const hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();
const label = (name) => ({ name });
const fix = (issue, extra = {}) => ({
  issue,
  title: `Issue ${issue}`,
  labels: [],
  pull: issue + 1,
  commit: `c${issue}`,
  phone: false,
  visible: true,
  ...extra,
});
const facts = (extra = {}) => ({
  config,
  now,
  paused: false,
  stable: { version: '1.8.1', at: hoursAgo(24) },
  regressions: [],
  blockers: [],
  reviewed: true,
  candidate: {
    nightly: '1.8.2-nightly.20270107.1',
    commit: 'soaked',
    sections: ['Fixed'],
    entries: 5,
    fixes: [1, 2, 3, 4, 5].map((issue) => fix(issue)),
  },
  ...extra,
});
const passed = [
  { name: 'verify', state: 'passed' },
  ...config.gates.map((workflow) => ({ name: workflow, workflow, state: 'passed' })),
];
const release = (extra = {}) => ({
  version: '1.8.2',
  commit: 'r',
  untouched: true,
  pull: { number: 9, draft: false, mergeable: true },
  gates: passed,
  ...extra,
});

describe('which issues a merge fixed', () => {
  it('reads closing keywords and ignores comments, code and plain references', () => {
    expect(
      closedIssues(
        [
          'Closes #1, fixes BotHarness/DeepSeekBot#2',
          'Resolved: https://github.com/BotHarness/DeepSeekBot/issues/3',
          'Refs #4 and closes other/repo#5',
          '<!-- Closes #6 -->',
          '`Closes #7`',
          '```\nCloses #8\n```',
          '~~~\nCloses #9\n~~~',
        ].join('\n'),
      ),
    ).toEqual([1, 2, 3]);
  });

  it('reads pull requests from merge subjects only', () => {
    const sha = 'a'.repeat(40);
    expect(
      mergedPulls(
        `${sha}\t2027-01-01T00:00:00Z\tMerge pull request #12 from o/b\n${sha}\t2027-01-01T00:00:00Z\tMerge main into #13\n`,
      ),
    ).toEqual([{ commit: sha, at: '2027-01-01T00:00:00Z', pull: 12 }]);
  });

  it('counts package source and the Provider pin as the computer side, not tests or the phone', () => {
    expect(reach(['packages/core/src/a.ts']).desktop).toBe(true);
    expect(reach(['scripts/product-artifacts.mjs']).desktop).toBe(true);
    expect(reach(['packages/core/test/a.test.ts', 'docs/a.md']).desktop).toBe(false);
    expect(reach(['apps/mobile/a.ts'])).toEqual({ desktop: false, phone: true });
  });

  it('keeps closed issues of computer-side merges and dates them from the last fix', () => {
    const issue = (number, extra = {}) => [
      number,
      { number, title: 't', state: 'closed', state_reason: 'completed', labels: [], ...extra },
    ];
    const fragment = (number) => ({
      section: 'Fixed',
      links: [`https://github.com/BotHarness/DeepSeekBot/issues/${number}`],
    });
    const fixes = fixesFrom({
      merges: [
        { commit: 'new', pull: 20, desktop: true, phone: false, entries: [] },
        { commit: 'old', pull: 10, desktop: true, phone: false, entries: [fragment(6)] },
        { commit: 'app', pull: 11, desktop: false, phone: true, entries: [fragment(5)] },
      ],
      pulls: new Map([
        [20, { body: 'Closes #1' }],
        [10, { body: 'Closes #1, closes #2, closes #3, closes #4. Refs #6' }],
        [11, { body: 'Closes #5' }],
      ]),
      issues: new Map([
        issue(1),
        issue(2),
        issue(3, { state: 'open' }),
        issue(4, { state_reason: 'not_planned' }),
        issue(5),
        issue(6),
      ]),
    });
    expect(fixes.map(({ issue: number, commit }) => [number, commit])).toEqual([
      [1, 'new'],
      [2, 'old'],
      [6, 'old'],
    ]);
  });
});

describe('soak', () => {
  it('skips deprecated nightlies, those past the dist-tag and those stable has overtaken', () => {
    const metadata = {
      'dist-tags': { nightly: '1.8.2-nightly.20270108.1' },
      versions: {
        '1.8.1': {},
        '1.8.1-nightly.20270101.1': {},
        '1.8.2-nightly.20270106.1': {},
        '1.8.2-nightly.20270107.1': { deprecated: 'bad' },
        '1.8.2-nightly.20270108.1': {},
        '1.8.2-nightly.20270109.1': {},
      },
      time: {},
    };
    expect(usableNightlies(metadata, '1.8.1').map(({ version }) => version)).toEqual([
      '1.8.2-nightly.20270106.1',
      '1.8.2-nightly.20270108.1',
    ]);
  });

  it('takes the newest nightly that is at least 48 hours old', () => {
    const nightlies = [
      { version: 'a', at: hoursAgo(72), commit: '1' },
      { version: 'b', at: hoursAgo(48), commit: '2' },
      { version: 'c', at: hoursAgo(47), commit: '3' },
    ];
    expect(soaked(nightlies, config.soakHours, now).version).toBe('b');
    expect(soaked(nightlies, 0, now).version).toBe('c');
    expect(soaked(nightlies.slice(2), config.soakHours, now)).toBeUndefined();
  });
});

describe('when a patch is worth shipping', () => {
  const reason = (fixes, stableAt = hoursAgo(24)) => shipReason({ config, fixes, stableAt, now });
  it('ships for one major fix, five user-facing fixes, or one fix after seven days', () => {
    expect(reason([fix(1, { labels: ['severity:major'], visible: false })])).toContain('#1');
    expect(reason([1, 2, 3, 4, 5].map((issue) => fix(issue)))).toContain('5 user-facing');
    expect(reason([fix(1)], hoursAgo(24 * 7))).toContain('7 days old');
  });
  it('waits otherwise', () => {
    expect(reason([1, 2, 3, 4].map((issue) => fix(issue)))).toBeUndefined();
    expect(reason([fix(1)], hoursAgo(24 * 7 - 1))).toBeUndefined();
    expect(reason([fix(1, { visible: false })], hoursAgo(24 * 30))).toBeUndefined();
  });
});

describe('the next action', () => {
  const action = (extra) => decide(facts(extra)).action;

  it('opens a release when a soaked patch is worth shipping', () => {
    expect(action()).toBe('open');
  });

  it('prepares a minor release for new features but leaves its merge to Vain', () => {
    const candidate = { ...facts().candidate, version: '1.9.0', sections: ['Added', 'Fixed'] };
    expect(action({ candidate })).toBe('open');
    const minor = (extra) => release({ version: '1.9.0', ...extra });
    expect(decide(facts({ release: minor() }))).toMatchObject({ action: 'none', confirm: true });
    const gates = [passed[0], { ...passed[1], state: 'failed' }];
    expect(decide(facts({ release: minor({ gates }) })).confirm).toBeUndefined();
    expect(action({ release: minor({ merged: true, pull: undefined }) })).toBe('tag');
  });

  it('leaves 1.8.1 to the people releasing it', () => {
    expect(config.after).toBe('1.8.1');
    expect(action({ stable: { version: '1.8.0', at: hoursAgo(900) } })).toBe('none');
    expect(
      action({
        stable: { version: '1.8.0', at: hoursAgo(900) },
        release: release({ merged: true }),
      }),
    ).toBe('none');
  });

  it.each([
    ['paused', { paused: true }],
    ['an open regression', { regressions: [7] }],
    ['a release blocker', { blockers: [8] }],
    ['no soaked nightly', { candidate: undefined }],
    ['a removal', { candidate: { ...facts().candidate, sections: ['Added', 'Removed'] } }],
    [
      'a breaking change',
      { candidate: { ...facts().candidate, sections: ['Breaking Changes', 'Fixed'] } },
    ],
    ['no ledger entry', { candidate: { ...facts().candidate, entries: 0 } }],
    [
      'a closed release PR for the same commit',
      { candidate: { ...facts().candidate, rejected: 9 } },
    ],
    [
      "someone else's work on the release branch",
      { candidate: { ...facts().candidate, taken: true } },
    ],
  ])('does not open a release with %s', (_, extra) => {
    expect(action(extra)).toBe('none');
  });

  it('runs the gates, then merges, then tags', () => {
    const gates = passed.map((gate) => (gate.workflow ? { ...gate, state: 'missing' } : gate));
    expect(decide(facts({ release: release({ gates }) }))).toMatchObject({
      action: 'dispatch',
      workflows: config.gates,
    });
    expect(action({ release: release() })).toBe('merge');
    expect(action({ release: release({ merged: true, pull: undefined }) })).toBe('tag');
  });

  it.each(['missing', 'pending', 'failed'])('does not merge while verify is %s', (state) => {
    const gates = [{ name: 'verify', state }, ...passed.slice(1)];
    expect(action({ release: release({ gates }) })).toBe('none');
  });

  it.each([
    ['the branch holds other changes', { release: release({ untouched: false }) }],
    ['the PR is a draft', { release: release({ pull: { number: 9, draft: true } }) }],
    ['a regression opened meanwhile', { release: release(), regressions: [7] }],
    ['nobody has to approve the publish', { release: release(), reviewed: false }],
  ])('does not merge when %s', (_, extra) => {
    expect(action(extra)).toBe('none');
  });

  it('does not tag without a publish approval or with an open regression', () => {
    const merged = release({ merged: true });
    expect(action({ release: merged, reviewed: false })).toBe('none');
    expect(action({ release: merged, regressions: [7] })).toBe('none');
  });

  it.each(['missing', 'pending', 'failed'])(
    'does not tag a hand-merged release with a %s gate',
    (state) => {
      const gates = [passed[0], { ...passed[1], state }];
      expect(action({ release: release({ merged: true, pull: undefined, gates }) })).toBe('none');
    },
  );

  it('asks for approval once the tagged release waits in its environment', () => {
    const run = { status: 'waiting', url: 'https://run' };
    expect(decide(facts({ release: release({ tagged: true, run }) }))).toMatchObject({
      action: 'none',
      approval: true,
    });
  });
});

describe('issue write-back', () => {
  const nightlies = [
    { version: '1.8.2-nightly.20270107.1', commits: new Set(['c1']) },
    { version: '1.8.2-nightly.20270108.1', commits: new Set(['c1', 'c2']) },
  ];
  const stable = { version: '1.8.1', commits: new Set(['c3']) };
  const context = { nightlies, stable };

  it('names the first nightly or the stable version that holds the fix', () => {
    expect(writeBackFor(fix(1), context).comment).toContain('1.8.2-nightly.20270107.1');
    expect(writeBackFor(fix(2), context).comment).toContain('1.8.2-nightly.20270108.1');
    expect(writeBackFor(fix(3, { labels: ['fixed:in-nightly'] }), context)).toMatchObject({
      label: 'released',
      remove: ['fixed:in-nightly'],
      comment: expect.stringContaining('Tobs 1.8.1'),
    });
  });

  it('only labels a fix that no build holds, and stays silent once the label is right', () => {
    expect(writeBackFor(fix(4), context)).toMatchObject({
      label: 'fixed:pending-release',
      comment: undefined,
    });
    expect(writeBackFor(fix(1, { labels: ['fixed:in-nightly'] }), context)).toBeUndefined();
  });

  it('retries a status label that an earlier run could not remove', () => {
    const labels = ['released', 'fixed:in-nightly'];
    expect(writeBackFor(fix(3, { labels }), context)).toMatchObject({
      label: 'released',
      remove: ['fixed:in-nightly'],
    });
  });

  it('says the phone app ships separately when the fix touched it', () => {
    expect(writeBackFor(fix(1, { phone: true }), context).comment).toContain('phone app');
    expect(writeBackFor(fix(1), context).comment).not.toContain('phone app');
  });
});

describe('regressions', () => {
  const issue = (number, extra) => ({
    number,
    state: 'open',
    labels: [],
    created_at: hoursAgo(1),
    body: '',
    ...extra,
  });
  it('marks reopened fixes and bug reports that name a published nightly', () => {
    const body = 'Tobs 1.8.2-nightly.20270107.1 crashes';
    const marks = regressionsToMark({
      since: hoursAgo(100),
      versions: ['1.8.2-nightly.20270107.1'],
      issues: [
        issue(1, { labels: [label('fixed:in-nightly')] }),
        issue(2, { body }),
        issue(3, { body, labels: [label('enhancement')] }),
        issue(4, { body, labels: [label('regression')] }),
        issue(5, { body: 'Tobs 1.8.2-nightly.20990101.1 crashes' }),
        issue(6, { body, pull_request: {} }),
        issue(7, { state: 'closed', labels: [label('fixed:in-nightly')] }),
        issue(8, { labels: [label('regression'), label('released')] }),
        issue(9, { body, labels: [label('release-train'), label('feature:release')] }),
      ],
    });
    expect(marks.map(({ issue: number }) => number)).toEqual([1, 2, 8]);
    expect(marks[0].remove).toEqual(['fixed:in-nightly']);
    expect(marks[2]).toMatchObject({ marked: true, remove: ['released'] });
  });
});

describe('failed nights', () => {
  const runs = (...conclusions) =>
    conclusions.map((conclusion, index) => ({ id: 9 - index, conclusion, html_url: `r${index}` }));
  it('reports two failures in a row and names the newest run', () => {
    expect(failingNightlies(runs('failure', 'timed_out', 'success'))).toEqual({
      count: 2,
      first: 8,
      url: 'r0',
    });
    expect(failingNightlies(runs('failure', 'cancelled', 'failure')).count).toBe(2);
  });
  it('stays quiet after one failure or a newer success', () => {
    expect(failingNightlies(runs('failure', 'success', 'failure'))).toBeUndefined();
    expect(failingNightlies(runs('success', 'failure', 'failure'))).toBeUndefined();
    expect(failingNightlies([])).toBeUndefined();
  });
});

describe('the milestone of a published version', () => {
  const milestones = ['v2.0', 'v01.9.0', 'v1.10.0', 'v1.9.0', 'v1.8.2', 'Plugins'].map(
    (title, number) => ({
      title,
      number,
    }),
  );
  it('moves to the next version milestone that is open', () => {
    const move = milestoneMove(milestones, '1.8.2');
    expect([move.from.title, move.to.title]).toEqual(['v1.8.2', 'v1.9.0']);
    expect(milestoneMove(milestones, '1.9.0').to.title).toBe('v1.10.0');
  });
  it('does nothing without a milestone for the version or a later one', () => {
    expect(milestoneMove(milestones, '1.8.1')).toBeUndefined();
    expect(milestoneMove(milestones, '1.10.0')).toBeUndefined();
  });
});

describe('the archived ledger', () => {
  const ledger = (summary) =>
    `# Log\n\n## [Unreleased]\n\n${summary}\n\n### Fixed\n\n- A ([#1](https://github.com/BotHarness/DeepSeekBot/issues/1)).\n\n## [1.8.1] - 2026-12-24\n\nOld.\n`;
  it('moves Unreleased under the version and stays valid in both languages', () => {
    const summary = releaseSummary('1.8.2', '1.8.1', 1);
    const archive = (markdown, text) =>
      archiveUnreleased(markdown, { version: '1.8.2', date: '2027-01-10', summary: text });
    const english = archive(ledger('Changes under development.'), summary.english);
    const chinese = archive(ledger('开发中的变化。'), summary.chinese);
    expect(english).toBe(
      ledger('Changes under development.').replace(
        '### Fixed',
        '## [1.8.2] - 2027-01-10\n\nTobs 1.8.2 includes 1 change made since 1.8.1.\n\n### Fixed',
      ),
    );
    expect(validateReleaseLedgerPair(english, chinese)).toEqual([]);
  });
  it('refuses an empty Unreleased', () => {
    const empty = '## [Unreleased]\n\nNothing.\n\n## [1.8.1] - 2026-12-24\n\nOld.\n';
    expect(() => archiveUnreleased(empty, { version: '1.8.2', date: 'd', summary: 's' })).toThrow();
  });
});

describe('the release commit', () => {
  const entry = (text) => `- ${text} ([#1](https://github.com/BotHarness/DeepSeekBot/issues/1)).`;
  const ledger = (summary, text) =>
    `# Changelog\n\n## [Unreleased]\n\n${summary}\n\n### Fixed\n\n${entry(text)}\n\n## [1.8.1] - 2026-12-24\n\n${summary}\n\n### Fixed\n\n${entry(text)}\n`;
  const release = { version: '1.8.2', stable: '1.8.1' };
  const gitDir = process.env.GIT_DIR;
  let repository;
  let source;
  let files;

  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repository,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: join(repository, '.git') },
      windowsHide: true,
    }).trim();
  const write = (contents) => {
    for (const [path, content] of Object.entries(contents))
      writeFileSync(join(repository, path), content);
  };
  const commit = (
    contents,
    { soak = 48, from = source, base = source, version = '1.8.2' } = {},
  ) => {
    git('checkout', '--quiet', '--detach', base);
    write(contents);
    git('add', '--all');
    const trailers = `Release-Train: ${version}\nSoaked-Commit: ${from}\nSoak-Hours: ${soak}`;
    git('commit', '--quiet', '--allow-empty', '-m', 'release', '-m', trailers);
    return git('rev-parse', 'HEAD');
  };

  beforeAll(() => {
    repository = mkdtempSync(join(tmpdir(), 'release-train-test-'));
    git('init', '--quiet');
    process.env.GIT_DIR = join(repository, '.git');
    mkdirSync(join(repository, 'changes'));
    write({
      'CHANGELOG.md': ledger('Changes under development.', 'A fix'),
      'CHANGELOG.zh.md': ledger('开发中的变化。', '一项修复'),
      'changes/README.md': 'Fragments\n',
      'code.js': 'one\n',
    });
    git('add', '--all');
    git('commit', '--quiet', '-m', 'source');
    source = git('rev-parse', 'HEAD');
    const candidate = { version: '1.8.2', ledger: ledgerAt(source), entries: 1 };
    files = releaseFiles(candidate, '1.8.1', '2027-01-10');
  });
  afterAll(() => {
    if (gitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = gitDir;
    rmSync(repository, { recursive: true, force: true });
  });

  it('is the archived ledger of its parent and nothing else', () => {
    expect(archivedFrom(commit(files), release)).toEqual({ source, soakHours: 48 });
    expect(archivedFrom(commit({}), release)).toBeUndefined();
    expect(archivedFrom(commit({ ...files, 'code.js': 'two\n' }), release)).toBeUndefined();
    const edited = files['CHANGELOG.md'].replace('A fix', 'Another fix');
    expect(archivedFrom(commit({ ...files, 'CHANGELOG.md': edited }), release)).toBeUndefined();
    expect(archivedFrom(commit(files, { from: 'f'.repeat(40) }), release)).toBeUndefined();
    expect(archivedFrom(commit(files), { ...release, version: '1.8.3' })).toBeUndefined();
  });

  it('carries the version its parent asks for', () => {
    const minor = releaseFiles(
      { version: '1.9.0', ledger: ledgerAt(source), entries: 1 },
      '1.8.1',
      '2027-01-10',
    );
    const wrong = commit(minor, { version: '1.9.0' });
    expect(archivedFrom(wrong, { version: '1.9.0', stable: '1.8.1' })).toBeUndefined();
  });

  it.each(['Removed', 'Breaking Changes'])('refuses a source with %s entries', (section) => {
    git('checkout', '--quiet', '--detach', source);
    const held = (text) => text.replace('### Fixed', `### ${section}`);
    write({
      'CHANGELOG.md': held(ledger('Changes under development.', 'A change')),
      'CHANGELOG.zh.md': held(ledger('开发中的变化。', '一项改动')),
    });
    git('commit', '--quiet', '--all', '-m', 'held source');
    const parent = git('rev-parse', 'HEAD');
    const archive = releaseFiles(
      { version: '1.8.2', ledger: ledgerAt(parent), entries: 1 },
      '1.8.1',
      '2027-01-10',
    );
    expect(archivedFrom(commit(archive, { from: parent, base: parent }), release)).toBeUndefined();
  });

  it('lists new features in the PR and says who merges it', () => {
    const body = (version, english) =>
      pullBody(
        {
          candidate: { version, commit: source, nightly: 'n', ledger: { english }, fixes: [] },
          stable: { version: '1.8.1' },
          config,
        },
        'a reason',
      );
    const fixed = ledger('Changes under development.', 'A fix');
    const added = fixed.replace('### Fixed', '### Added');
    expect(body('1.8.2', fixed)).toContain('The train merges it when');
    expect(body('1.8.2', fixed)).not.toContain('New features');
    expect(body('1.9.0', added)).toContain('Vain merges this PR with a merge commit');
    expect(body('1.9.0', added)).toMatch(/## New features\n\n- A fix/u);
  });

  it('needs a published nightly that has soaked as long as the commit says', () => {
    const untouched = (soak, age, sha = source) =>
      isUntouched(commit(files, { soak }), {
        ...release,
        now,
        nightlies: [{ version: 'n', commit: sha, at: hoursAgo(age) }],
      });
    expect(untouched(48, 48)).toBe(true);
    expect(untouched(48, 47)).toBe(false);
    expect(untouched(0, 1)).toBe(true);
    expect(untouched(48, 72, 'other')).toBe(false);
  });
});

describe('the workflow', () => {
  const workflow = parse(
    readFileSync(new URL('../../.github/workflows/release-train.yml', import.meta.url), 'utf8'),
  );
  it('keeps the App key out of the job that reads issue text', () => {
    expect(JSON.stringify(workflow.jobs.observe)).not.toContain('secrets.');
    expect(workflow.jobs.observe.permissions.contents).toBe('read');
    expect(workflow.jobs.observe.if).toContain('refs/heads/main');
    expect(workflow.jobs.act.environment).toBe('release-train');
  });
  it('also starts after workflows whose names exist, because schedules run late', () => {
    const names = ['npm-nightly', 'health', 'npm-release'].map(
      (file) =>
        parse(readFileSync(new URL(`../../.github/workflows/${file}.yml`, import.meta.url), 'utf8'))
          .name,
    );
    expect(workflow.on.workflow_run.workflows).toEqual(names);
    expect(workflow.on.push.branches).toEqual(['main']);
  });
  it('cannot publish to npm by itself', () => {
    expect(JSON.stringify(workflow)).not.toMatch(/id-token|NPM_TOKEN|npm publish/u);
  });
});
