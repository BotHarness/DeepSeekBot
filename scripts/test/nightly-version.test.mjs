import semver from 'semver';
import { describe, expect, it } from 'vitest';

import { distTagFor, releaseVersion } from '../npm-prerelease.mjs';
import {
  holdReason,
  nightlyBase,
  nightlyVersion,
  provenanceCommit,
  publishedVersions,
} from '../nightly-version.mjs';

const attestation = (predicateType, statement) => ({
  predicateType,
  bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') } },
});

describe('nightly version', () => {
  it('is a prerelease of the next patch while Unreleased holds only fixes', () => {
    expect(nightlyBase('1.8.1', ['Fixed', 'Security'])).toBe('1.8.2');
  });

  it('moves to the next minor once Unreleased holds a feature', () => {
    expect(nightlyBase('1.8.1', ['Fixed', 'Added'])).toBe('1.9.0');
  });

  it('refuses a prerelease as the last stable version', () => {
    expect(() => nightlyBase('1.8.2-nightly.20261223.1', [])).toThrow();
  });

  it('counts the nightlies already published that day, whatever their base', () => {
    const published = [
      '1.8.1',
      '1.8.2-nightly.20261222.1',
      '1.8.2-nightly.20261223.2',
      '1.9.0-rc.1',
    ];
    const night = { stable: '1.8.1', sections: ['Added'], published };
    expect(nightlyVersion({ ...night, date: '20261223' })).toBe('1.9.0-nightly.20261223.3');
    expect(nightlyVersion({ ...night, date: '20261224' })).toBe('1.9.0-nightly.20261224.1');
  });

  it('never goes below the last nightly when a feature ships in a patch', () => {
    const night = { sections: ['Fixed'], date: '20261225', published: [] };
    const previous = '1.9.0-nightly.20261224.1';
    const version = nightlyVersion({ ...night, stable: '1.8.1', previous });
    expect(version).toBe('1.9.0-nightly.20261225.1');
    expect(semver.gt(version, previous)).toBe(true);
    expect(nightlyVersion({ ...night, stable: '1.9.0', previous })).toBe(
      '1.9.1-nightly.20261225.1',
    );
  });

  it('sorts after the last stable and before any stable that can follow', () => {
    const version = nightlyVersion({
      stable: '1.8.1',
      sections: ['Fixed'],
      date: '20261223',
      published: [],
    });
    expect(releaseVersion(version)).toBe(version);
    expect(distTagFor(version)).toBe('nightly');
    expect(semver.gt(version, '1.8.1')).toBe(true);
    for (const next of ['1.8.2', '1.8.3', '1.9.0']) expect(semver.lt(version, next)).toBe(true);
    expect(semver.lt(version, '1.8.2-nightly.20261224.1')).toBe(true);
  });

  it('counts a nightly that reached any package, even when the first package failed', async () => {
    const read = async (path) =>
      path === encodeURIComponent('@botharness/ui')
        ? { versions: { '1.8.1-nightly.20261222.1': {} } }
        : path === encodeURIComponent('@botharness/core')
          ? undefined
          : { versions: { '1.8.0': {} } };
    expect(
      nightlyVersion({
        stable: '1.8.0',
        sections: ['Fixed'],
        date: '20261222',
        published: await publishedVersions(read),
      }),
    ).toBe('1.8.1-nightly.20261222.2');
  });

  it('holds a nightly that would move the tag back or publish a new Provider first', () => {
    const provider = { name: '@botharness/im-provider', version: '4.32.0-botharness.28' };
    const ready = {
      version: '1.8.1-nightly.20261223.1',
      previous: '1.8.1-nightly.20261222.1',
      provider,
      pinned: provider,
      providerPublished: true,
    };
    expect(holdReason(ready)).toBeUndefined();
    expect(holdReason({ ...ready, previous: undefined })).toBeUndefined();
    expect(holdReason({ ...ready, previous: '1.9.0-nightly.20261222.1' })).toContain('lower than');
    expect(holdReason({ ...ready, providerPublished: false })).toContain('has not been published');
    expect(
      holdReason({ ...ready, pinned: { ...provider, version: '4.32.0-botharness.27' } }),
    ).toContain('has not been published');
  });

  it('reads the source commit from npm provenance', () => {
    const commit = '93deb34e287a2b91a25bc319465995a704618120';
    const attestations = {
      attestations: [
        attestation('https://github.com/npm/attestation/tree/main/specs/publish/v0.1', {}),
        attestation('https://slsa.dev/provenance/v1', {
          predicate: {
            buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: commit } }] },
          },
        }),
      ],
    };
    expect(provenanceCommit(attestations)).toBe(commit);
    expect(provenanceCommit(undefined)).toBeUndefined();
    expect(
      provenanceCommit({ attestations: attestations.attestations.slice(0, 1) }),
    ).toBeUndefined();
  });
});
