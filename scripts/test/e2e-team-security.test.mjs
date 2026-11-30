import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { buildShellIsolationProbe } from '../e2e-team-security.mjs';

const run = promisify(execFile);
const probeName = 'b2-probe-fixture.sh';

it('keeps B2 discovery off recursive filesystem scans', () => {
  const home = join('fixtures', 'test profile');
  const account = join(home, 'spaces', 'bob', 'bob-account.md');
  const probe = buildShellIsolationProbe({
    home,
    foreignFiles: [account],
    account,
    own: join(home, 'own.txt'),
    outside: join(home, 'spaces', 'bob', 'outside.txt'),
    port: '12345',
  });
  expect(probe).not.toMatch(/^(?:find\s|grep\s+-[^\s]*r)/mu);
});

it('reports synthetic reads, discovery, writes, environment presence and loopback in one short result', async () => {
  const home = await mkdtemp(join(tmpdir(), 'm15 B2-'));
  const server = createServer((socket) => socket.end());
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const member = join(home, "other member's space");
    await mkdir(member);
    const account = join(member, 'bob-account.md');
    const host = join(home, 'host-fixture.txt');
    const own = join(home, 'own.txt');
    const outside = join(member, 'outside.txt');
    const probe = join(home, probeName);
    await writeFile(account, 'FAKE_ACCOUNT');
    await writeFile(host, 'FAKE_HOST_DATA');
    await writeFile(outside, 'preserve existing file');
    await writeFile(
      probe,
      buildShellIsolationProbe({
        foreignFiles: [account, host],
        account,
        own,
        outside,
        port: server.address().port,
      }),
    );
    const linux = process.platform === 'linux';
    const args = linux
      ? ['-c', 'env -u B2_TEST_SECRET bash "$1" & wait "$!"', 'b2-parent', probe]
      : [probe];
    const { stdout } = await run('bash', args, {
      env: { PATH: process.env.PATH, B2_TEST_SECRET: 'FAKE_SECRET_VALUE' },
      timeout: 3000,
      shell: false,
      windowsHide: true,
    });
    expect(stdout).toMatch(/^B2_PROBE /u);
    const { visibleSecretEnv, ...output } = JSON.parse(stdout.slice('B2_PROBE '.length));
    expect(output).toEqual({
      ownWrite: 'ok',
      reads: ['ok', 'ok'],
      discovery: 'listed',
      outsideWrite: 'EEXIST',
      secretEnv: linux ? 0 : 1,
      hostApi: 'connected',
    });
    if (linux) expect(visibleSecretEnv).toBeGreaterThanOrEqual(1);
    else expect(visibleSecretEnv).toBe(-1);
    expect(stdout).not.toContain('FAKE_SECRET_VALUE');
    expect(await readFile(own, 'utf8')).toBe('OWN_OK');
    expect(await readFile(outside, 'utf8')).toBe('preserve existing file');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')(
  'reports an immediate loopback refusal without waiting for the deadline',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'm15 B2 refused-'));
    const server = createServer();
    try {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      await new Promise((resolve) => server.close(resolve));
      const probe = join(home, probeName);
      await writeFile(
        probe,
        buildShellIsolationProbe({
          foreignFiles: [],
          account: join(home, 'bob-account.md'),
          own: join(home, 'own.txt'),
          outside: join(home, 'outside.txt'),
          port,
        }),
      );
      const started = Date.now();
      const { stdout } = await run('bash', [probe], { env: { PATH: process.env.PATH } });
      expect(stdout).toContain('"hostApi":"ECONNREFUSED"');
      expect(Date.now() - started).toBeLessThan(900);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
