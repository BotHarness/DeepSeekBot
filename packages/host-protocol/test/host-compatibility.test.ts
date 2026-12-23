import { describe, expect, it } from 'vitest';
import {
  readDshCompatibility,
  recommendedDshVersion,
  TOBS_DSH_RANGE,
} from '../src/host-compatibility.js';

describe('readDshCompatibility', () => {
  it.each([
    ['0.2.2-rc.5', true],
    ['0.2.0-rc.2', true],
    ['0.2.0', true],
    ['0.2.3-alpha.3', true],
    ['0.2.3-alpha.3+vendor.1', true],
    ['0.2.3', true],
    ['0.2.4-alpha.1', false],
    ['0.2.2-rc.5+build.7', true],
    ['0.3.0-alpha.1', false],
    ['0.3.0-rc.3', false],
    ['0.3.0-rc.4', true],
    ['0.3.0-rc.5', true],
    ['0.3.0', true],
    ['0.3.1-alpha.1', false],
    ['0.1.9', false],
  ] as const)('classifies %s', (dshVersion, supported) => {
    expect(readDshCompatibility({ dshVersion })).toEqual({ dshVersion, supported });
  });

  it.each([
    ['0.1.9', '0.2.2-rc.5'],
    ['0.2.4-alpha.1', '0.2.2-rc.5'],
    ['0.3.0-rc.3', '0.3.0-rc.4'],
    ['0.3.1+build.7', '0.3.0-rc.4'],
  ])('recommends a supported version of the same line for %s', (dshVersion, recommended) => {
    expect(readDshCompatibility({ dshVersion })?.supported).toBe(false);
    expect(recommendedDshVersion(dshVersion)).toBe(recommended);
    expect(readDshCompatibility({ dshVersion: recommended })?.supported).toBe(true);
  });

  it('names every supported line in the range shown to people', () => {
    expect(TOBS_DSH_RANGE).toBe('>=0.2.0-0 <0.2.4-0 || >=0.3.0-rc.4 <0.3.1-0');
  });

  it.each([
    '',
    'latest',
    '0.2',
    '0.2.2+',
    '0.2.2+a+b',
    '0.2.2-01',
    '0.2.2-01+build.7',
    '0.2.2-rc.05',
  ])('gives no verdict for %j', (dshVersion) => {
    expect(readDshCompatibility({ dshVersion })).toBeUndefined();
  });
});
