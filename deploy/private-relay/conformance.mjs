import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';

const PROTOCOL_V2 = 'botharness-private-v2';
const PROTOCOL_V3 = 'botharness-private-v3';
const protocolHeader = 'X-BotHarness-Relay-Protocol';
const CHANNEL = '/botharness-device/channel';
const token = () => randomBytes(32).toString('hex');

function claimCredential(value, origin) {
  if (/^[a-f0-9]{64}$/u.test(value)) return { bearer: value, format: 'legacy' };
  const [, codeOrigin, name, key] =
    /^tobs-relay-v1:(https:\/\/[^\s#]+)#([a-z0-9][a-z0-9-]{0,31})\.([a-f0-9]{64})$/u.exec(value) ??
    [];
  if (!name || !key || (codeOrigin !== origin && !/^http:\/\/127\.0\.0\.1:\d+$/u.test(origin)))
    throw new Error('Invalid claim input or connect code origin mismatch');
  return { bearer: `${name}.${key}`, format: 'code' };
}

export async function runConformance({ origin, keyA, keyB, expiredCode, log = () => {} }) {
  const results = [];
  const sockets = [];
  const check = async (name, run) => {
    try {
      await run();
      results.push({ name, ok: true });
      log(`ok ${name}`);
    } catch (error) {
      results.push({ name, ok: false, error: error.message });
      log(`not ok ${name}: ${error.message}`);
    }
  };
  const expect = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const claim = (bearer, body) =>
    fetch(`${origin}/claim`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const ws = origin.replace(/^http/u, 'ws');
  const upgrade = async (path, headers) => {
    const socket = new WebSocket(ws + path, { headers, followRedirects: false });
    sockets.push(socket);
    const [event, status] = await Promise.race([
      once(socket, 'open').then(() => ['open']),
      once(socket, 'unexpected-response').then(([, response]) => {
        response.resume();
        return ['refused', response.statusCode];
      }),
      once(socket, 'error').then(() => ['refused']),
    ]);
    return event === 'open' ? { socket } : { status };
  };
  const open = async (path, headers) => (await upgrade(path, headers)).socket;
  const next = (socket, ms = 3000) =>
    Promise.race([
      once(socket, 'message').then(([data]) => data.toString()),
      new Promise((resolve) => setTimeout(() => resolve(undefined), ms)),
    ]);
  const claimA = claimCredential(keyA, origin);
  const claimB = claimCredential(keyB, origin);
  const a = { owner: token(), phone: token() };
  const b = { owner: token(), phone: token() };
  let hostA, hostB, phoneA, phoneB, v3;
  try {
    await check('health advertises v2', async () => {
      const response = await fetch(`${origin}/health`, { redirect: 'error' });
      const value = await response.json();
      expect(response.ok, `status ${response.status}`);
      expect(Array.isArray(value.protocols) && value.protocols.includes(PROTOCOL_V2), 'no v2');
      v3 = value.protocols.includes(PROTOCOL_V3);
    });
    await check('unknown claim key is refused', async () => {
      const response = await claim(token(), { ownerToken: token(), phoneToken: token() });
      expect(response.status === 403, `status ${response.status}`);
    });
    if (expiredCode)
      await check('expired connect code is refused', async () => {
        const { bearer } = claimCredential(expiredCode, origin);
        const response = await claim(bearer, { ownerToken: token(), phoneToken: token() });
        expect(response.status === 410, `status ${response.status}`);
        expect((await response.json()).code === 'connect-code-expired', 'wrong refusal code');
      });
    await check('competing claims for one Host key: exactly one wins', async () => {
      const rival = { owner: token(), phone: token() };
      const responses = await Promise.all([
        claim(claimA.bearer, { ownerToken: a.owner, phoneToken: a.phone }),
        claim(claimA.bearer, { ownerToken: rival.owner, phoneToken: rival.phone }),
      ]);
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses[0] === 200 && statuses[1] === 409, `statuses ${statuses.join(',')}`);
      if (responses[1].status === 200) Object.assign(a, rival);
    });
    await check('replayed claim is refused', async () => {
      const response = await claim(claimA.bearer, { ownerToken: a.owner, phoneToken: a.phone });
      expect(response.status === 409, `status ${response.status}`);
      if (claimA.format === 'code')
        expect((await response.json()).code === 'connect-code-used', 'wrong refusal code');
    });
    await check('second Host claims its own key', async () => {
      const response = await claim(claimB.bearer, { ownerToken: b.owner, phoneToken: b.phone });
      expect(response.status === 200, `status ${response.status}`);
    });
    await check('phone token cannot act as a Host', async () => {
      expect(!(await open('/host', { Authorization: `Bearer ${a.phone}` })), 'accepted');
    });
    await check('Host A connects', async () => {
      hostA = await open('/host', { Authorization: `Bearer ${a.owner}` });
      expect(hostA, 'refused');
    });
    await check('a second control socket for Host A is refused', async () => {
      expect(!(await open('/host', { Authorization: `Bearer ${a.owner}` })), 'accepted');
    });
    await check('valid phone for an offline Host gets 503, unknown token gets 403', async () => {
      const valid = await upgrade(CHANNEL, { Authorization: `Bearer ${b.phone}` });
      expect(valid.status === 503, `valid token status ${valid.status}`);
      const unknown = await upgrade(CHANNEL, { Authorization: `Bearer ${token()}` });
      expect(unknown.status === 403, `unknown token status ${unknown.status}`);
    });
    await check('Host B connects', async () => {
      hostB = await open('/host', { Authorization: `Bearer ${b.owner}` });
      expect(hostB, 'refused');
    });
    await check('phone A reaches only Host A', async () => {
      const toA = next(hostA);
      const toB = next(hostB, 800);
      phoneA = await open(CHANNEL, { Authorization: `Bearer ${a.phone}` });
      expect(phoneA, 'refused');
      const opened = JSON.parse((await toA) ?? '{}');
      expect(opened.type === 'open' && /^[a-f0-9]{32}$/u.test(opened.id), 'no open on A');
      expect((await toB) === undefined, 'Host B saw phone A');
      const inbound = next(hostA);
      phoneA.send('opaque-a');
      const data = JSON.parse((await inbound) ?? '{}');
      expect(data.type === 'data' && data.id === opened.id && data.data === 'opaque-a', 'data');
      const outbound = next(phoneA);
      hostA.send(JSON.stringify({ type: 'data', id: opened.id, data: 'reply-a' }));
      expect((await outbound) === 'reply-a', 'reply');
    });
    await check('valid phone at the per-Host channel limit gets 429', async () => {
      for (let channel = 1; channel < 32; channel++) {
        expect(
          await open(CHANNEL, { Authorization: `Bearer ${a.phone}` }),
          `channel ${channel + 1} refused`,
        );
      }
      const valid = await upgrade(CHANNEL, { Authorization: `Bearer ${a.phone}` });
      expect(valid.status === 429, `valid token status ${valid.status}`);
      const unknown = await upgrade(CHANNEL, { Authorization: `Bearer ${token()}` });
      expect(unknown.status === 403, `unknown token status ${unknown.status}`);
    });
    await check('phone B admits with X-BotHarness-Admission and reaches only Host B', async () => {
      const toB = next(hostB);
      const toA = next(hostA, 800);
      phoneB = await open(CHANNEL, { 'X-BotHarness-Admission': b.phone });
      expect(phoneB, 'refused');
      expect(JSON.parse((await toB) ?? '{}').type === 'open', 'no open on B');
      expect((await toA) === undefined, 'Host A saw phone B');
    });
    await check('Host A disconnect closes only phone A', async () => {
      const closed = once(phoneA, 'close');
      hostA.close();
      await closed;
      const outbound = next(phoneB);
      const toB = next(hostB);
      phoneB.send('still-b');
      const data = JSON.parse((await toB) ?? '{}');
      expect(data.data === 'still-b', 'phone B lost');
      hostB.send(JSON.stringify({ type: 'data', id: data.id, data: 'reply-b' }));
      expect((await outbound) === 'reply-b', 'reply B');
    });
    await check('Host A releases its claim without touching Host B', async () => {
      const response = await fetch(`${origin}/claim`, {
        method: 'DELETE',
        redirect: 'error',
        headers: { Authorization: `Bearer ${a.owner}` },
      });
      expect(response.status === 200, `status ${response.status}`);
      expect(!(await open('/host', { Authorization: `Bearer ${a.owner}` })), 'A still admitted');
      const replay = await claim(claimA.bearer, { ownerToken: token(), phoneToken: token() });
      expect(replay.status === 409, `released key reused: ${replay.status}`);
      expect(phoneB.readyState === WebSocket.OPEN, 'phone B closed');
    });
    if (v3) {
      await check('v3 revokes phone A and preserves phone B on the same Host', async () => {
        const legacyClosed = once(phoneB, 'close');
        hostB.close();
        await legacyClosed;
        const control = await open('/host', {
          Authorization: `Bearer ${b.owner}`,
          [protocolHeader]: PROTOCOL_V3,
        });
        expect(control, 'v3 control refused');
        const ownerStatus = async () =>
          (
            await fetch(`${origin}/status`, {
              redirect: 'error',
              headers: { Authorization: `Bearer ${b.owner}` },
            })
          ).json();
        expect(
          (await ownerStatus()).admissionMode === 'shared',
          'claim migrated before registration',
        );
        const registration = async (...tokens) => {
          const id = randomBytes(16).toString('hex');
          const ack = next(control);
          control.send(
            JSON.stringify({
              type: 'admissions',
              id,
              entries: tokens.map((value) => ({
                hash: createHash('sha256').update(value).digest('hex'),
              })),
            }),
          );
          const result = JSON.parse((await ack) ?? '{}');
          expect(
            result.type === 'admissions-ack' && result.id === id,
            'registration not acknowledged',
          );
        };
        const first = token();
        const second = token();
        const dial = (value) => upgrade(CHANNEL, { Authorization: `Bearer ${value}` });
        await registration(first, second);
        expect(
          (await ownerStatus()).admissionMode === 'per-device',
          'registration did not migrate claim',
        );
        expect((await dial(b.phone)).status === 403, 'legacy pairing token was not retired');
        const opened = next(control);
        const { socket: revoked } = await dial(first);
        expect(revoked, 'phone A was refused before revocation');
        expect(JSON.parse((await opened) ?? '{}').type === 'open', 'no open for A');
        const revokedClosed = once(revoked, 'close');
        await registration(second);
        await revokedClosed;
        expect((await dial(first)).status === 403, 'phone A was not refused with 403');
        const surviving = next(control);
        const { socket: approved } = await dial(second);
        expect(approved, 'phone B was refused');
        let message = JSON.parse((await surviving) ?? '{}');
        if (message.type === 'close') message = JSON.parse((await next(control)) ?? '{}');
        expect(message.type === 'open', 'no open for B');
        const inbound = next(control);
        approved.send('approved-phone');
        const data = JSON.parse((await inbound) ?? '{}');
        expect(data.data === 'approved-phone' && data.id === message.id, 'phone B lost');
        const outbound = next(approved);
        control.send(JSON.stringify({ type: 'data', id: data.id, data: 'approved-reply' }));
        expect((await outbound) === 'approved-reply', 'phone B reply lost');
        const approvedClosed = once(approved, 'close');
        control.close();
        await approvedClosed;
        expect((await dial(second)).status === 503, 'offline approved phone did not receive 503');
        expect((await dial(first)).status === 403, 'offline revoked phone did not receive 403');
      });
    }
  } finally {
    for (const socket of sockets) socket.terminate();
  }
  return { ok: results.every((result) => result.ok), results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      origin: { type: 'string' },
      'key-a-file': { type: 'string' },
      'key-b-file': { type: 'string' },
      'expired-code-file': { type: 'string' },
    },
  });
  if (!values.origin || !values['key-a-file'] || !values['key-b-file']) {
    console.error(
      'Usage: node conformance.mjs --origin https://relay.example.com --key-a-file <file> --key-b-file <file>\nUse two unused Host claim keys or connect codes. Optional: --expired-code-file <file>. The run claims both and releases Host A.',
    );
    process.exitCode = 2;
  } else {
    const result = await runConformance({
      origin: values.origin.replace(/\/$/u, ''),
      keyA: readFileSync(values['key-a-file'], 'utf8').trim(),
      keyB: readFileSync(values['key-b-file'], 'utf8').trim(),
      expiredCode: values['expired-code-file']
        ? readFileSync(values['expired-code-file'], 'utf8').trim()
        : undefined,
      log: (line) => console.log(line),
    });
    console.log(result.ok ? 'conformance: pass' : 'conformance: fail');
    process.exitCode = result.ok ? 0 : 1;
  }
}
