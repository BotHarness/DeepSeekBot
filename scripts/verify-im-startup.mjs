import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dshCommand } from './dev-instance.mjs';

const cancellation = new AbortController();
const { signal } = cancellation;
for (const name of ['SIGINT', 'SIGTERM']) {
  process.on(name, () => {
    if (signal.aborted) return;
    process.exitCode = name === 'SIGINT' ? 130 : 143;
    cancellation.abort();
  });
}

const channels = [
  'qq',
  'weixin',
  'feishu',
  'discord',
  'dingtalk',
  'wecom',
  'wecom-app',
  'slack',
  'telegram',
  'whatsapp',
  'imessage',
  'email',
  'matrix',
  'office',
];

async function freePort(port = 0) {
  const server = createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const selected = server.address().port;
  server.close();
  await once(server, 'close');
  return selected;
}

async function readStatus(origin, cookie, channel) {
  const method = 'dsh-im/' + channel;
  const response = await fetch(origin + '/api/' + method, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: crypto.randomUUID(),
      method,
      payload: { method: 'connection.status', payload: {} },
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  const { result } = await response.json().catch(() => ({}));
  return {
    channel,
    http: response.status,
    ok:
      response.ok &&
      result?.ok === true &&
      typeof result.value === 'object' &&
      result.value !== null,
    state: result?.value?.state,
    code: result?.error?.code,
    stage: result?.error?.details?.stage,
  };
}

async function run(runtime, home, phase) {
  const [command, cli] = dshCommand(runtime);
  const port = await freePort();
  const log = join(home, phase + '.log');
  const record = (event) =>
    appendFileSync(
      join(home, 'resources.jsonl'),
      JSON.stringify({ time: new Date(), phase, port, log, runtime, ...event }) + '\n',
    );
  const env = {
    DSH_HOME: home,
    HOME: home,
    USERPROFILE: home,
    BOTHARNESS_TELEMETRY: '0',
    BOTHARNESS_UNREDACTED_HOST_OUTPUT: '1',
  };
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'ComSpec', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  record({ launcher: process.pid, cleanup: 'terminate owned Host and check port' });
  const fd = openSync(log, 'wx', 0o600);
  const child = spawn(
    command,
    [cli, '--profile', 'im-check', '--port', String(port), '--no-open'],
    {
      cwd: runtime,
      env,
      stdio: ['ignore', fd, fd],
      shell: false,
      windowsHide: true,
    },
  );
  closeSync(fd);
  const exit = once(child, 'exit');
  try {
    record({ pid: child.pid });
    const origin = 'http://127.0.0.1:' + port;
    const deadline = Date.now() + 120000;
    let url;
    while (!url && Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error('Host exited during startup');
      await delay(250, undefined, { signal });
      url = readFileSync(log, 'utf8').match(
        /http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9._-]+/u,
      )?.[0];
    }
    if (!url || new URL(url).origin !== origin) throw new Error('Missing isolated Host login');
    const login = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('Host authentication failed');
    for (const read of ['initial', 'reread']) {
      const results = await Promise.all(
        channels.map((channel) => readStatus(origin, cookie, channel)),
      );
      console.log(JSON.stringify({ phase, read, results }));
      if (results.some((item) => !item.ok)) process.exitCode = 1;
    }
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const forceStop = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      await exit;
    } finally {
      clearTimeout(forceStop);
    }
    await freePort(port);
    record({ stopped: child.pid, portFree: true });
  }
}

if (!process.argv[2])
  throw new Error(`Usage: node "${process.argv[1]}" <isolated npm runtime directory>`);
const runtime = resolve(process.argv[2]);
const fromRuntime = createRequire(join(runtime, 'package.json'));
const fromTobs = createRequire(join(runtime, 'node_modules/@botharness/tobs/package.json'));
if (fromRuntime.resolve('@botharness/im-provider') !== fromTobs.resolve('@botharness/im-provider'))
  throw new Error(
    'Tobs resolves a nested IM Provider. Use an absolute file override in the isolated npm runtime.',
  );
const version = (name) =>
  JSON.parse(readFileSync(join(runtime, 'node_modules', name, 'package.json'), 'utf8')).version;
const versions = {
  node: process.version,
  dsh: version('@deepseek-ai/dsh'),
  tobs: version('@botharness/tobs'),
  provider: version('@botharness/im-provider'),
};
const home = mkdtempSync(join(runtime, 'im-check-'));
const profile = join(home, 'profiles', 'im-check');
mkdirSync(profile, { recursive: true });
writeFileSync(
  join(profile, 'package.json'),
  JSON.stringify({
    private: true,
    name: 'dsh-profile-im-check',
    dependencies: {
      '@botharness/tobs': versions.tobs,
      '@botharness/im-provider': versions.provider,
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@botharness/tobs'],
      },
    },
  }),
);
console.error('Private verification directory:', home);
console.log(JSON.stringify(versions));
try {
  for (const phase of ['startup', 'restart']) {
    signal.throwIfAborted();
    await run(runtime, home, phase);
  }
} catch (error) {
  if (!signal.aborted || error.name !== 'AbortError') throw error;
}
