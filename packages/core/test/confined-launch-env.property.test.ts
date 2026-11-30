import { spawnSync } from 'node:child_process';

import fc from 'fast-check';
import { expect, it } from 'vitest';

import { confinedArgv, NETWORK_RUNNER } from '../src/execution/linux-confinement.js';
import { SECRET_ENV_PATTERN, type ShellReach } from '../src/execution/shell-reach.js';

const plan: ShellReach = {
  readable: [],
  writable: [],
  hidden: [],
  tools: [],
  home: '/tmp',
  env: {
    set: { HOME: '/tmp', TMPDIR: '/tmp', BH_PLAN_TOKEN: 'confined-launch-fixture-value' },
    unset: ['HIDDEN_PATH'],
    secretPattern: SECRET_ENV_PATTERN,
  },
  network: 'filtered',
};

it.skipIf(process.platform !== 'linux').each([false, true])(
  'scrubs a generated launch environment before bwrap (network=%s)',
  (network) => {
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.stringMatching(/^[A-Z][A-Z0-9]{0,10}$/u),
          fc.string({ maxLength: 40 }).filter((value) => !value.includes('\0')),
          { minKeys: 1, maxKeys: 5 },
        ),
        (generated) => {
          const argv = confinedArgv(plan, 'read-only', ['/bin/true'], network);
          const bwrap = argv.indexOf('bwrap');
          const separator = argv.indexOf('--', bwrap + 1);
          const args = argv.slice(0, separator + 1).concat('-0');
          args[bwrap] = '/usr/bin/env';
          if (network)
            args[args.indexOf(NETWORK_RUNNER)] = `
              test "$PATH" = /usr/bin:/bin &&
              test "$TMPDIR" = /original-temp &&
              test "$LC_ALL" = C &&
              test -z "\${HOME+x}\${DSH_LATE+x}\${HIDDEN_PATH+x}\${BH_NON_SECRET+x}" ||
                exit 98
              shift
              exec "$@"
            `;
          const env = {
            PATH: '/usr/bin:/bin',
            HOME: '/original',
            TMPDIR: '/original-temp',
            LC_ALL: 'C',
            BH_NON_SECRET: 'keep',
            SHLVL: '7',
            HIDDEN_PATH: 'confined-launch-fixture-value',
            DEEPSEEKBOT_HOST: 'confined-launch-fixture-value',
            DEEPSEEKBOT_HOST_TOKEN: 'confined-launch-fixture-value',
            DEEPSEEKBOT_AGENT_TOKEN: 'confined-launch-fixture-value',
            DSH_LATE: 'confined-launch-fixture-value',
            ...Object.fromEntries(
              Object.entries(generated).flatMap(([name, value]) => [
                [`PLAIN_${name}_VALUE`, value],
                [`synthetic_${name}_token`, 'confined-launch-fixture-value'],
              ]),
            ),
          };
          expect(args.join('\0')).not.toContain('confined-launch-fixture-value');
          const [command, ...parameters] = args;
          if (!command) throw new Error('missing launcher');
          const result = spawnSync(command, parameters, {
            env,
            encoding: 'utf8',
            shell: false,
            windowsHide: true,
          });
          expect(result.status).toBe(0);
          const entries = new Map(
            result.stdout
              .split('\0')
              .filter(Boolean)
              .map((entry) => {
                const separator = entry.indexOf('=');
                return [entry.slice(0, separator), entry.slice(separator + 1)];
              }),
          );
          expect(
            [...entries.keys()].filter((name) => new RegExp(SECRET_ENV_PATTERN, 'iu').test(name)),
          ).toEqual([]);
          expect(entries.has('HIDDEN_PATH')).toBe(false);
          expect(entries.get('HOME')).toBe('/tmp');
          expect(entries.get('TMPDIR')).toBe('/tmp');
          expect(entries.get('SHLVL')).toBe('7');
          expect(entries.get('BH_NON_SECRET')).toBe('keep');
          for (const [name, value] of Object.entries(generated))
            expect(entries.get(`PLAIN_${name}_VALUE`)).toBe(value);
        },
      ),
      { numRuns: 20 },
    );
  },
);
