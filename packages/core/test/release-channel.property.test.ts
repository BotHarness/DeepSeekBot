import fc from 'fast-check';
import { expect, it } from 'vitest';
import { newestTag } from '../src/release/service.js';
import { compareVersions } from '../src/release/version.js';

const core = fc
  .tuple(fc.integer({ min: 1, max: 9 }), fc.nat({ max: 9 }), fc.nat({ max: 9 }))
  .map((parts) => parts.join('.'));
const nightly = fc
  .tuple(core, fc.integer({ min: 20261201, max: 20271231 }), fc.integer({ min: 1, max: 9 }))
  .map(([version, day, n]) => `${version}-nightly.${day}.${n}`);
const beta = fc.tuple(core, fc.nat({ max: 9 })).map(([version, n]) => `${version}-beta.${n}`);

it('never offers a nightly on Stable, and offers the newest stable or nightly on Nightly', () => {
  fc.assert(
    fc.property(
      fc.oneof(core, nightly, beta),
      core,
      nightly,
      beta,
      (current, latest, night, next) => {
        const tags = { latest, nightly: night, next };
        expect(newestTag(tags, current, 'stable')).not.toContain('-nightly');
        const offered = newestTag(tags, current, 'nightly')!;
        expect(compareVersions(offered, latest)).toBeGreaterThanOrEqual(0);
        expect(compareVersions(offered, night)).toBeGreaterThanOrEqual(0);
        if (!current.includes('-beta')) expect(offered).not.toContain('-beta');
      },
    ),
  );
});
