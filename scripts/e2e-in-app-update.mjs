import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect } from 'node:net';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { boot, run } from './e2e-fresh-profile-install.mjs';
import { verifiedProductArtifacts } from './packaged-profile.mjs';
import { productDsh } from './product-artifacts.mjs';

const usage =
  'Use node scripts/e2e-in-app-update.mjs <target-artifacts> <fresh-output> (--from <published version> | --from-artifacts <directory>) [--package <name>] [--dsh-version <version>] [--port <port>]';
const REGISTRY = 'registry.npmjs.org';
const NIGHTLY = '99.0.0-nightly.20000101.1';
const PUBLISHED = '2000-01-01T00:00:00.000Z';

function packedManifest(directory, filename) {
  const packed = run('tar', ['-xOf', join(directory, filename), 'package/package.json'], {});
  assert.equal(packed.status, 0, `Could not read ${filename}`);
  return JSON.parse(packed.stdout);
}

function overlay(sets, latest) {
  const packages = new Map();
  const files = new Map();
  for (const set of sets) {
    const { artifacts, platformArtifacts = [] } = JSON.parse(
      readFileSync(join(set, 'artifacts.json'), 'utf8'),
    );
    for (const artifact of [...artifacts, ...platformArtifacts]) {
      const { name, version, filename, integrity } = artifact;
      const path = `/${name}/-/${filename}`;
      files.set(path, join(set, filename));
      const versions = packages.get(name) ?? {};
      versions[version] = {
        ...packedManifest(set, filename),
        dist: { tarball: `https://${REGISTRY}${path}`, integrity },
      };
      packages.set(name, versions);
    }
  }
  for (const versions of packages.values()) {
    const current = versions[latest];
    if (current === undefined) continue;
    const stale = JSON.parse(JSON.stringify(current).replaceAll(`"${latest}"`, `"${NIGHTLY}"`));
    if (stale.botharness) stale.botharness.schemaGeneration -= 1;
    versions[NIGHTLY] = stale;
  }
  return { packages, files };
}

function createCertificate(directory) {
  const key = join(directory, 'registry.key');
  const cert = join(directory, 'registry.crt');
  const created = run(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
      ...['-keyout', key, '-out', cert, '-subj', `/CN=${REGISTRY}`],
      ...['-addext', `subjectAltName=DNS:${REGISTRY}`],
    ],
    {},
  );
  assert.equal(created.status, 0, 'openssl could not create the registry certificate');
  const trusted = join(directory, 'trusted.crt');
  const inherited = process.env.NODE_EXTRA_CA_CERTS;
  writeFileSync(
    trusted,
    [cert, ...(inherited ? [inherited] : [])].map((path) => readFileSync(path, 'utf8')).join('\n'),
  );
  return { key: readFileSync(key), cert: readFileSync(cert), trusted };
}

export async function startRegistry({ directory, sets, latest }) {
  const { packages, files } = overlay(sets, latest);
  const { key, cert, trusted } = createCertificate(directory);
  const requests = [];
  const answer = async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, `https://${REGISTRY}`).pathname);
    requests.push(path);
    const json = (value) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(value));
    };
    try {
      if (files.has(path)) {
        response.end(readFileSync(files.get(path)));
        return;
      }
      const tags = { latest, next: latest, nightly: NIGHTLY };
      const tagged = /^\/-\/package\/(.+)\/dist-tags$/u.exec(path)?.[1];
      if (tagged !== undefined && packages.has(tagged)) {
        json(tags);
        return;
      }
      const [, name, version] = /^\/((?:@[^/]+\/)?[^/]+)(?:\/([^/]+))?$/u.exec(path) ?? [];
      const local = packages.get(name);
      if (version !== undefined && local?.[version] !== undefined) {
        json(local[version]);
        return;
      }
      const upstream = await fetch(`https://${REGISTRY}${request.url}`, {
        headers: { accept: local ? 'application/json' : (request.headers.accept ?? '*/*') },
      });
      if (local !== undefined && version === undefined) {
        const published = upstream.ok ? await upstream.json() : { name, versions: {}, time: {} };
        json({
          ...published,
          'dist-tags': local[latest]
            ? { ...published['dist-tags'], ...tags }
            : published['dist-tags'],
          versions: { ...published.versions, ...local },
          time: {
            ...published.time,
            ...Object.fromEntries(Object.keys(local).map((entry) => [entry, PUBLISHED])),
          },
        });
        return;
      }
      response.statusCode = upstream.status;
      response.setHeader('content-type', upstream.headers.get('content-type') ?? '');
      response.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (error) {
      response.statusCode = 502;
      response.end(String(error));
    }
  };
  const registry = createTlsServer({ key, cert }, (request, response) => {
    void answer(request, response);
  });
  const sockets = new Set();
  const inherited = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : undefined;
  const proxy = createServer((_, response) => response.writeHead(405).end());
  proxy.on('connect', (request, socket, head) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    const local = request.url === `${REGISTRY}:443`;
    const [host, port] = request.url.split(':');
    const target = local
      ? connect(registry.address().port, '127.0.0.1')
      : inherited === undefined
        ? connect(Number(port), host)
        : connect(Number(inherited.port), inherited.hostname);
    sockets.add(target);
    target.on('error', () => socket.destroy());
    target.on('connect', () => {
      if (!local && inherited !== undefined)
        target.write(`CONNECT ${request.url} HTTP/1.1\r\nHost: ${request.url}\r\n\r\n`);
      else socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
      target.write(head);
      target.pipe(socket);
      socket.pipe(target);
    });
  });
  for (const server of [registry, proxy])
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${proxy.address().port}`;
  return {
    requests,
    env: {
      HTTPS_PROXY: url,
      https_proxy: url,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      NODE_USE_ENV_PROXY: '1',
      NODE_EXTRA_CA_CERTS: trusted,
      SSL_CERT_FILE: trusted,
    },
    stop() {
      for (const socket of sockets) socket.destroy();
      registry.closeAllConnections();
      registry.close();
      proxy.close();
    },
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      'from-artifacts': { type: 'string' },
      package: { type: 'string', default: '@botharness/tobs' },
      'dsh-version': { type: 'string', default: productDsh },
      port: { type: 'string', default: '32970' },
    },
  });
  if (positionals.length !== 2 || !values.from === !values['from-artifacts'])
    throw new Error(usage);
  const target = resolve(positionals[0]);
  const output = resolve(positionals[1]);
  if (existsSync(output)) throw new Error('Use a fresh output directory');
  const latest = verifiedProductArtifacts(target).productVersion;
  const earlier = values['from-artifacts'] && resolve(values['from-artifacts']);
  const from = earlier ? verifiedProductArtifacts(earlier).productVersion : values.from;
  const name = values.package;
  const runtime = join(output, 'runtime');
  const home = join(output, 'dsh-home');
  const userHome = join(output, 'user-home');
  for (const directory of [runtime, home, userHome])
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  const registry = await startRegistry({
    directory: output,
    sets: earlier ? [earlier, target] : [target],
    latest,
  });
  const env = { ...process.env, DSH_HOME: home, HOME: userHome, BOTHARNESS_TELEMETRY: '0' };
  for (const key of Object.keys(env))
    if (/API_KEY|TOKEN|SECRET|PASSWORD|NODE_AUTH|DEEPSEEKBOT_HOST/iu.test(key)) delete env[key];
  env.PATH = [join(runtime, 'node_modules/.bin'), env.PATH].join(delimiter);
  const installed = { cwd: runtime, env };
  writeFileSync(join(runtime, 'package.json'), '{"private":true}\n');
  try {
    const dshInstall = run(
      'npm',
      ['install', `@deepseek-ai/dsh@${values['dsh-version']}`, '--no-audit', '--no-fund'],
      installed,
    );
    assert.equal(dshInstall.status, 0, 'DSH did not install');
    for (const key of Object.keys(env))
      if (/^npm_config_(?:https?[_-]?)?(?:no)?proxy$/iu.test(key)) delete env[key];
    Object.assign(env, registry.env);
    const dsh = join(runtime, 'node_modules/.bin/dsh');
    const profile = run(
      dsh,
      ['--profile', 'qa', '--from-default-profile', 'web', '--dump-config'],
      installed,
    );
    assert.equal(profile.status, 0, 'The web Profile template did not initialize');
    const manifestPath = join(home, 'profiles/qa/package.json');
    const products = () => {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const tobs = (entry) => ['deepseekbot', '@botharness/tobs'].includes(entry);
      return {
        dependencies: Object.keys(manifest.dependencies ?? {}).filter(tobs),
        bundles: manifest.dsh.profile.bundles.filter(tobs),
      };
    };
    const add = await promisify(execFile)(
      dsh,
      ['plugin', '--profile', 'qa', 'add', `${name}@${from}`],
      { ...installed, maxBuffer: 64 * 1024 * 1024, shell: false, windowsHide: true },
    ).catch((error) => error);
    writeFileSync(join(output, 'install.private.log'), `${add.stdout}\n${add.stderr}`, {
      mode: 0o600,
    });
    assert.ok(!(add instanceof Error), `${name}@${from} did not install`);
    assert.deepEqual(products(), { dependencies: [name], bundles: [name] });

    const port = Number(values.port);
    const start = (step) =>
      boot({ dsh, runtime, env, port, log: join(output, `${step}.private.log`) });
    const ready = async (host) => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const info = await host.rpc('releaseInfo').catch(() => undefined);
        if (info?.identity?.kind === 'release') return info.version;
        assert.ok(Date.now() < deadline, `Release identity: ${JSON.stringify(info?.identity)}`);
        await new Promise((done) => setTimeout(done, 500));
      }
    };
    const before = await start('before');
    let bot;
    let update;
    try {
      assert.equal(await ready(before), from);
      bot = (await before.rpc('create', { displayName: 'In-app update Bot' })).bot;
      update = await before.rpc('releaseUpdate', { force: true });
      assert.equal(update.status, 'available', JSON.stringify(update));
      assert.equal(update.latest, latest);
      assert.equal(update.package, name);
      assert.equal(update.installable, true);
      const requestId = randomUUID();
      await before.rpc('releaseInstall', { version: latest, requestId }).catch(() => undefined);
      const deadline = Date.now() + 180_000;
      const version = () =>
        JSON.parse(
          readFileSync(join(home, 'profiles/qa/node_modules', name, 'package.json'), 'utf8'),
        ).version;
      while (version() !== latest) {
        assert.ok(Date.now() < deadline, 'The in-app install did not finish');
        await new Promise((done) => setTimeout(done, 500));
      }
      assert.deepEqual(products(), { dependencies: [name], bundles: [name] });
    } finally {
      await before.stop();
    }
    const after = await start('after');
    try {
      assert.equal(await ready(after), latest);
      assert.ok((await after.rpc('list')).bots.some((entry) => entry.slug === bot.slug));
      assert.equal((await after.rpc('releaseUpdate', { force: true })).status, 'current');
      assert.equal(
        (await after.rpc('releaseChannelSet', { channel: 'nightly' })).channel,
        'nightly',
      );
      assert.equal(
        (await after.rpc('releaseUpdate', { force: true })).status,
        'current',
        `${NIGHTLY} cannot open the database of ${latest} and must not be offered`,
      );
    } finally {
      await after.stop();
    }
    const report = { package: name, dsh: values['dsh-version'], from, to: latest, state: 'passed' };
    writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report));
  } finally {
    registry.stop();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
