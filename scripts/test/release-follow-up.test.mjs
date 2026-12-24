import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  applyFollowUp,
  checkedPackage,
  followUpBody,
  followUpFor,
  releaseNotes,
  staleFixtures,
} from '../release-follow-up.mjs';
import { guidanceFiles, syncInstallGuidance } from '../sync-install-guidance.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const repository = 'BotHarness/DeepSeekBot';

describe('when a follow-up is due', () => {
  const pull = { number: 7, head: { ref: 'release-follow-up/v1.8.2' } };
  it('starts once npm is ahead of the install guides', () => {
    expect(followUpFor({ stable: '1.8.1', installed: '1.8.1', pulls: [] })).toBeUndefined();
    expect(followUpFor({ stable: '1.8.1', installed: '1.8.2', pulls: [] })).toBeUndefined();
    expect(followUpFor({ stable: '1.8.2', installed: '1.8.1', pulls: [] })).toEqual({
      version: '1.8.2',
      branch: 'release-follow-up/v1.8.2',
      pull: undefined,
    });
  });
  it('finds the PR of the same version only', () => {
    expect(followUpFor({ stable: '1.8.2', installed: '1.8.1', pulls: [pull] }).pull).toBe(pull);
    expect(
      followUpFor({ stable: '1.8.3', installed: '1.8.1', pulls: [pull] }).pull,
    ).toBeUndefined();
  });
});

describe('the registry read-back', () => {
  const commit = 'a'.repeat(40);
  const attestationsOf = (gitCommit) => {
    const statement = {
      predicate: { buildDefinition: { resolvedDependencies: [{ digest: { gitCommit } }] } },
    };
    const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
    return {
      attestations: [
        {
          predicateType: 'https://slsa.dev/provenance/v1',
          bundle: { dsseEnvelope: { payload } },
        },
      ],
    };
  };
  const check = (latest, attestations) =>
    checkedPackage({
      name: 'deepseekbot',
      version: '1.8.2',
      commit,
      metadata: {
        'dist-tags': { latest },
        versions: { '1.8.2': { dist: { integrity: 'sha512-x' } } },
      },
      attestations,
    });
  it('accepts a package built from the tag, or one without provenance', () => {
    expect(check('1.8.2', attestationsOf(commit)).attested).toBe(true);
    expect(check('1.8.2').attested).toBe(false);
  });
  it('refuses another version or another commit', () => {
    expect(() => check('1.8.1')).toThrow('latest is 1.8.1');
    expect(() => check('1.8.2', attestationsOf('b'.repeat(40)))).toThrow('was built from');
  });
});

describe('upgrade fixtures', () => {
  it('keeps the new version and the newest one of an earlier minor line', () => {
    const names = ['README.md', 'v1.7.0.db.gz', 'v1.8.1.db.gz'];
    expect(staleFixtures([...names, 'v1.8.2.db.gz'], '1.8.2')).toEqual(['v1.8.1.db.gz']);
    expect(staleFixtures([...names, 'v1.9.0.db.gz'], '1.9.0')).toEqual(['v1.7.0.db.gz']);
  });
  it('keeps an older patch when no earlier minor line has a fixture', () => {
    expect(staleFixtures(['v1.8.1.db.gz', 'v1.8.2.db.gz'], '1.8.2')).toEqual([]);
  });
});

describe('the GitHub Release draft', () => {
  const ledger = (summary, text) =>
    `# Log\n\n## [Unreleased]\n\nNext.\n\n## [1.8.2] - 2027-01-10\n\n${summary}\n\n### Fixed\n\n- ${text} ([#1](https://github.com/${repository}/issues/1)).\n\n## [1.8.1] - 2026-12-24\n\nOld.\n\n### Fixed\n\n- Old entry ([#2](https://github.com/${repository}/issues/2)).\n`;
  const notes = (text = 'Repaired A') =>
    releaseNotes({
      version: '1.8.2',
      repository,
      english: ledger('One change.', text),
      chinese: ledger('一项改动。', '修复了 A'),
    });
  it('holds this version only, Chinese first', () => {
    const body = notes();
    expect(body.indexOf('修复了 A')).toBeGreaterThan(0);
    expect(body.indexOf('Repaired A')).toBeGreaterThan(body.indexOf('修复了 A'));
    expect(body).toContain('`@botharness/tobs@1.8.2`');
    expect(body).toContain(`https://github.com/${repository}/compare/v1.8.1...v1.8.2`);
    expect(body).not.toContain('Old entry');
  });
  it('links to the changelog instead of the entries when they do not fit', () => {
    const body = notes('Repaired A '.repeat(12_000).trim());
    expect(body.length).toBeLessThan(5_000);
    expect(body).toContain('blob/v1.8.2/CHANGELOG.md');
  });
  it('refuses a version without a dated entry', () => {
    expect(() =>
      releaseNotes({ version: '1.8.3', repository, english: ledger('a', 'b'), chinese: '' }),
    ).toThrow('no dated 1.8.3');
  });
});

describe('the follow-up change', () => {
  const fixtures = 'packages/core/test/fixtures/release-upgrade';
  let tree;
  afterEach(() => rmSync(tree, { recursive: true, force: true }));
  const checkout = () => {
    tree = mkdtempSync(join(tmpdir(), 'release-follow-up-'));
    for (const path of [...guidanceFiles, 'scripts/install-release.json', fixtures]) {
      mkdirSync(dirname(join(tree, path)), { recursive: true });
      cpSync(join(root, path), join(tree, path), { recursive: true });
    }
  };
  it('moves the guides and fixtures to the new version', () => {
    checkout();
    const fixture = join(tree, 'made.db.gz');
    writeFileSync(fixture, 'made');
    applyFollowUp(tree, { version: '99.0.0', fixture });
    expect(() => syncInstallGuidance(tree, true)).not.toThrow();
    for (const path of guidanceFiles.filter((name) => name.startsWith('docs/')))
      expect(readFileSync(join(tree, path), 'utf8')).toContain('@botharness/tobs@99.0.0');
    const archives = readdirSync(join(tree, fixtures)).filter((name) => name.endsWith('.gz'));
    expect(archives).toHaveLength(2);
    expect(archives).toContain('v99.0.0.db.gz');
  });
  it('leaves the fixtures alone when none was made, and says so', () => {
    checkout();
    const before = readdirSync(join(tree, fixtures));
    applyFollowUp(tree, { version: '99.0.0' });
    expect(readdirSync(join(tree, fixtures))).toEqual(before);
    expect(followUpBody({ version: '99.0.0', draftUrl: 'u', fixture: false })).toContain(
      'could not be made',
    );
  });
});

describe('the workflow', () => {
  it('runs the published package without the App or write access', () => {
    const { jobs, permissions } = parse(
      readFileSync(join(root, '.github/workflows/release-train.yml'), 'utf8'),
    );
    expect(permissions).toEqual({ contents: 'read' });
    expect(jobs.fixture.environment).toBeUndefined();
    expect(jobs.fixture.permissions).toBeUndefined();
    expect(JSON.stringify(jobs.fixture)).not.toContain('secrets.');
    expect(jobs.fixture.steps[0].with['persist-credentials']).toBe(false);
    expect(jobs['follow-up'].environment).toBe('release-train');
  });
});
