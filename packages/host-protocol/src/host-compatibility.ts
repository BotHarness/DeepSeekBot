export const HOST_COMPATIBILITY_PATH = '/api/botharness/host-compatibility';
export const TOBS_DSH_RANGE = '>=0.2.0-0 <0.2.3-0';
export const TOBS_DSH_RECOVERY_VERSION = '0.2.2-rc.5';

export function readDshCompatibility(value: unknown) {
  if (typeof value !== 'object' || value === null || !('dshVersion' in value)) return;
  const { dshVersion } = value;
  if (typeof dshVersion !== 'string') return;
  const core =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/u.exec(
      dshVersion,
    );
  if (!core) return;
  const [, major, minor, patch] = core;
  return {
    dshVersion,
    supported: major === '0' && minor === '2' && Number(patch) < 3,
  };
}
