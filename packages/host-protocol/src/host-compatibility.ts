import { compareVersions, isReleaseVersion } from './release-version.js';

export const HOST_COMPATIBILITY_PATH = '/api/botharness/host-compatibility';
const SUPPORTED_DSH = [
  { from: '0.2.0-0', before: '0.2.4-0', recommended: '0.2.2-rc.5' },
  { from: '0.3.0-rc.4', before: '0.3.1-0', recommended: '0.3.0-rc.5' },
  { from: '0.4.0-rc.1', before: '0.4.0-rc.2', recommended: '0.4.0-rc.1' },
] as const;

export const TOBS_DSH_RANGE = SUPPORTED_DSH.map(({ from, before }) => `>=${from} <${before}`).join(
  ' || ',
);

export function recommendedDshVersion(dshVersion: string): string {
  const [earlier, current, next] = SUPPORTED_DSH;
  const precedence = dshVersion.split('+', 1)[0]!;
  if (compareVersions(precedence, '0.4.0-0') >= 0) return next.recommended;
  return compareVersions(precedence, '0.3.0-0') < 0 ? earlier.recommended : current.recommended;
}

const DSH_03_DECLARED_NODE_RANGE = '^24.22.3 || >=26.13.1';

export function requiredNodeRange(dshVersion: string, nodeVersion: string): string | undefined {
  const dsh = dshVersion.split('+', 1)[0]!;
  if (!isReleaseVersion(dsh) || !isReleaseVersion(nodeVersion)) return;
  if (compareVersions(dsh, '0.3.0-rc.4') < 0) return;
  const supported =
    compareVersions(nodeVersion, '26.13.1') >= 0 ||
    (compareVersions(nodeVersion, '24.22.3') >= 0 && compareVersions(nodeVersion, '25.0.0-0') < 0);
  return supported ? undefined : DSH_03_DECLARED_NODE_RANGE;
}

export function readHostNodeVersion(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('nodeVersion' in value)) return;
  return typeof value.nodeVersion === 'string' ? value.nodeVersion : undefined;
}

export function readDshCompatibility(value: unknown) {
  if (typeof value !== 'object' || value === null || !('dshVersion' in value)) return;
  const { dshVersion } = value;
  if (typeof dshVersion !== 'string') return;
  const precedence = dshVersion.split('+', 1)[0]!;
  if (!/^[^+]+(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/u.test(dshVersion)) return;
  if (!isReleaseVersion(precedence)) return;
  return {
    dshVersion,
    supported: SUPPORTED_DSH.some(
      ({ from, before }) =>
        compareVersions(precedence, from) >= 0 && compareVersions(precedence, before) < 0,
    ),
  };
}
