import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ROOT, trackedFiles } from '../ci-plan.mjs';
import {
  apkIdentity,
  appendRecord,
  assertApk,
  assertNewest,
  composeNotes,
  decide,
  expiredApks,
  missingSettings,
  mobilePaths,
  mobilePathsAt,
  newestGreen,
  releaseBody,
  stableWork,
  storeBuilds,
  withdrawnBuilds,
} from '../mobile-nightly.mjs';
import {
  appStoreClient,
  appStoreToken,
  normalizeCertificate,
  playClient,
} from '../mobile-stores.mjs';

const workflow = parse(
  readFileSync(new URL('../../.github/workflows/mobile-nightly.yml', import.meta.url), 'utf8'),
);
const certificate = 'ab'.repeat(32);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const credentials = {
  keyId: 'KEY',
  issuerId: 'ISSUER',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};

function server(answer) {
  const calls = [];
  const fetcher = async (url, { method, body }) => {
    const { pathname, searchParams } = new URL(url);
    const call = { method, path: pathname, query: searchParams, body: body && JSON.parse(body) };
    calls.push(call);
    const { status = 200, data = {} } = answer(call) ?? {};
    return new Response(
      status === 204 ? null : data instanceof Buffer ? data : JSON.stringify(data),
      {
        status,
      },
    );
  };
  return { calls, fetcher };
}

describe('mobile nightly decision', () => {
  const last = { commit: 'a', ios: { done: true }, android: { done: true } };
  it('skips with the missing names until every credential is set', () => {
    const missing = missingSettings({ EXPO_TOKEN: 'set', R2_ACCESS_KEY_ID: '' });
    expect(missing).not.toContain('EXPO_TOKEN');
    expect(missing).toContain('R2_ACCESS_KEY_ID');
    expect(decide({ missing, commit: 'b' })).toMatchObject({ publish: false });
  });
  it('builds a change, retries an undelivered night and leaves an unchanged night alone', () => {
    const base = { missing: [], commit: 'b', last, behind: false };
    expect(decide({ ...base, last: undefined, changed: 0 }).publish).toBe(true);
    expect(decide({ ...base, changed: 2 }).publish).toBe(true);
    expect(decide({ ...base, changed: 0 }).publish).toBe(false);
    expect(decide({ ...base, changed: 2, behind: true }).publish).toBe(false);
    expect(decide({ ...base, commit: undefined, changed: 2 }).publish).toBe(false);
    const undelivered = { ...last, ios: { done: false } };
    expect(decide({ ...base, last: undelivered, changed: 0 }).publish).toBe(true);
  });
  it('counts files the app imports from other workspace packages', () => {
    const paths = mobilePaths(trackedFiles(), (file) => readFileSync(join(ROOT, file), 'utf8'));
    expect(paths).toContain('packages/core/src/bots/primary-color.ts');
    expect(paths).not.toContain('packages/core/src/index.ts');
  });
  it('traces imports in the chosen commit when a newer commit removed them', () => {
    const folder = mkdtempSync(join(tmpdir(), 'mobile-paths-'));
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
        cwd: folder,
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
      }).trim();
    const save = (file, text) => writeFileSync(join(folder, file), text);
    try {
      git('init', '--quiet');
      mkdirSync(join(folder, 'apps/mobile/src'), { recursive: true });
      mkdirSync(join(folder, 'packages/core/src'), { recursive: true });
      save('packages/core/src/color.ts', 'export const color = 1;\n');
      save(
        'apps/mobile/src/ui.ts',
        "import { color } from '../../../packages/core/src/color.ts';\n",
      );
      git('add', '.');
      git('commit', '--quiet', '--no-gpg-sign', '-m', 'uses color');
      const chosen = git('rev-parse', 'HEAD');
      save('apps/mobile/src/ui.ts', 'export {};\n');
      git('commit', '--quiet', '--no-gpg-sign', '-am', 'drops color');
      expect(mobilePathsAt(chosen, folder)).toContain('packages/core/src/color.ts');
      expect(mobilePathsAt('HEAD', folder)).not.toContain('packages/core/src/color.ts');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  it('takes the newest commit that passed verify', () => {
    expect(newestGreen(['c', 'b', 'a'], ['a', 'b'])).toBe('b');
    expect(newestGreen(['c'], [])).toBeUndefined();
  });
});

describe('mobile nightly records', () => {
  const finished = (platform, extra) => ({
    id: platform,
    platform,
    status: 'FINISHED',
    appVersion: '1.8.0',
    appBuildVersion: '19',
    ...extra,
  });
  it('reads both store builds and refuses another version or an unfinished build', () => {
    expect(storeBuilds([finished('IOS'), finished('ANDROID')], '1.8.0')).toEqual({
      ios: { buildId: 'IOS', number: 19 },
      android: { buildId: 'ANDROID', number: 19 },
    });
    expect(() => storeBuilds([finished('IOS'), finished('ANDROID')], '1.8.1')).toThrow('expected');
    expect(() =>
      storeBuilds([finished('IOS'), finished('ANDROID', { status: 'ERRORED' })], '1.8.0'),
    ).toThrow('ANDROID');
  });
  it('keeps whole notes within the store limit and drops link targets', () => {
    const entry = 'Fixed the list ([#1](https://example.com/1)).';
    expect(composeNotes([entry], 'en', 500)).toBe('• Fixed the list (#1).');
    expect(composeNotes([entry, entry], 'en', 30)).toBe('• Fixed the list (#1).');
    expect(composeNotes([], 'zh', 500)).toBe('修复和改进。');
  });
  it('writes notes without the symbols App Store Connect refuses', () => {
    expect(composeNotes(['点搜索框旁的 ✕ 现在会关闭搜索（#6431）。'], 'zh', 500)).toBe(
      '• 点搜索框旁的 × 现在会关闭搜索（#6431）。',
    );
    const part = fc.constantFrom(
      '✕',
      '❌',
      '✅',
      '⚠️',
      '👨‍👩‍👧',
      '😀',
      '**',
      '“文字”',
      'text ',
      '×',
      '• ',
    );
    fc.assert(
      fc.property(
        fc.array(fc.array(part, { size: 'max', maxLength: 30 }).map((parts) => parts.join(''))),
        fc.integer({ min: 0, max: 500 }),
        (entries, limit) => {
          const notes = composeNotes(entries, 'en', limit);
          expect(notes).not.toMatch(/[✕❌✅⚠\ufe0f\u200d\ud800-\udfff]/);
          expect(notes.length).toBeLessThanOrEqual(
            Math.max(limit, 'Fixes and improvements.'.length),
          );
        },
      ),
    );
  });
  it('replaces the record of a re-run and expires only the oldest APKs', () => {
    const night = (run) => ({ run, android: { apk: { name: `${run}.apk` } } });
    expect(appendRecord([night('1')], { run: '1' })).toEqual([{ run: '1' }]);
    expect(expiredApks([night('3'), { run: 'x' }, night('2'), night('1')], 2)).toEqual(['1.apk']);
  });
  it('keeps a retried older run behind the newer nightly', () => {
    const newer = { run: '20' };
    expect(appendRecord([newer], { run: '9' })).toEqual([newer, { run: '9' }]);
    expect(() => assertNewest([newer], '9')).toThrow('newer nightly');
    expect(() => assertNewest([newer], '20')).not.toThrow();
  });
  it('completes the stable download and its GitHub Release independently', () => {
    const source = { version: '1.8.0' };
    const release = { assets: [{ name: 'tobs-1.8.0-20.apk' }] };
    const current = { versionCode: 20, url: 'https://download/android/tobs-1.8.0-20.apk' };
    const served = 'attachment; filename="tobs-1.8.0-20.apk"';
    const work = (input) => stableWork({ versionCode: 20, ...input });
    expect(work({})).toEqual({ download: true, github: false });
    expect(work({ current, served, source })).toEqual({
      download: false,
      github: true,
    });
    expect(work({ current, served, source, release })).toEqual({
      download: false,
      github: false,
    });
    expect(work({ current: { versionCode: 21 } }).download).toBe(false);
    const older = served.replace('20.apk', '19.apk');
    expect(work({ current, served: older, source, release }).download).toBe(true);
    expect(work({ current, source, release }).download).toBe(true);
  });
  it('reads the withdrawn build numbers', () => {
    expect([...withdrawnBuilds('20, 21 22')]).toEqual([20, 21, 22]);
    expect(withdrawnBuilds(undefined).size).toBe(0);
  });
  it('says which store did not get the build', () => {
    const body = releaseBody({
      version: '1.8.0',
      date: '2026-12-24',
      commit: 'abc',
      notes: { en: 'EN', zh: 'ZH' },
      ios: { number: 19 },
      android: { number: 20, done: true },
    });
    expect(body).toContain('iOS build 19: not delivered');
    expect(body).toContain('Android build 20: on Play internal testing');
    expect(body).not.toContain('APK:');
  });
  it('accepts only the app, build and signature Play reported', () => {
    const actual = apkIdentity(
      "package: name='app.deepseekbot.mobile' versionCode='20' versionName='1.8.0' platformBuild",
      `Signer #1 certificate SHA-256 digest: ${certificate}`,
      'android:name(0x01010003)="app.deepseekbot.mobile.MainApplication"',
    );
    const expected = { packageName: 'app.deepseekbot.mobile', versionCode: 20, certificate };
    expect(() => assertApk(actual, expected)).not.toThrow();
    for (const change of [{ versionCode: 21 }, { certificate: 'cd'.repeat(32) }])
      expect(() => assertApk(actual, { ...expected, ...change })).toThrow('expected');
  });
  it('refuses an APK that only opens when Google Play installed it', () => {
    const actual = apkIdentity(
      "package: name='app.deepseekbot.mobile' versionCode='17' versionName='1.8.0'",
      `Signer #1 certificate SHA-256 digest: ${certificate}`,
      'android:name(0x01010003)="com.pairip.licensecheck.LicenseActivity"',
    );
    const expected = { packageName: 'app.deepseekbot.mobile', versionCode: 17, certificate };
    expect(() => assertApk(actual, expected)).toThrow('automatic protection');
  });
  it('finds the Play key among the signers of a hybrid-signed APK', () => {
    const line = (label, byte) => `${label} certificate SHA-256 digest: ${byte.repeat(32)}`;
    const { certificates } = apkIdentity(
      "package: name='app.deepseekbot.mobile' versionCode='17' versionName='1.8.0'",
      [
        line('V3.2 Hybrid Classical Signer: (minSdkVersion=37, maxSdkVersion=2147483647)', '8c'),
        line('V3.2 Hybrid PQC Signer: (minSdkVersion=37, maxSdkVersion=2147483647)', '9d'),
        line('V3.0 Signer: (minSdkVersion=24, maxSdkVersion=36)', 'ab'),
        line('Source Stamp Signer', '32'),
      ].join('\n'),
      '',
    );
    expect(certificates).toEqual(['8c', '9d', 'ab'].map((byte) => byte.repeat(32)));
  });
});

describe('Google Play client', () => {
  const client = (answer) => {
    const { calls, fetcher } = server(answer);
    const play = playClient({ token: 't', packageName: 'app', fetcher, wait: async () => {} });
    return { calls, play };
  };
  it('completes the internal release with notes in one committed edit', async () => {
    const { calls, play } = client(({ path }) =>
      path.endsWith('/edits') ? { data: { id: 'E' } } : undefined,
    );
    await play.releaseToInternal({ versionCode: 20, name: 'n', notes: { en: 'EN', zh: 'ZH' } });
    const [, update, commit] = calls;
    expect(update.path).toMatch(/\/tracks\/internal$/);
    expect(update.body.releases[0]).toMatchObject({ versionCodes: ['20'], status: 'completed' });
    expect(commit.path).toMatch(/E:commit$/);
    expect(calls.some((call) => call.path.includes('production'))).toBe(false);
  });
  it('drops the edit when a change is refused', async () => {
    const { calls, play } = client(({ path, method }) => {
      if (path.endsWith('/edits')) return { data: { id: 'E' } };
      return method === 'PUT' ? { status: 403, data: { error: 'denied' } } : undefined;
    });
    await expect(
      play.releaseToInternal({ versionCode: 20, name: 'n', notes: { en: '', zh: '' } }),
    ).rejects.toThrow('403');
    expect(calls.at(-1).method).toBe('DELETE');
  });
  it('ignores a staged production rollout', async () => {
    const { play } = client(({ path }) => {
      if (path.endsWith('/edits')) return { data: { id: 'E' } };
      if (!path.endsWith('/tracks/production')) return undefined;
      return {
        data: {
          releases: [
            { status: 'inProgress', versionCodes: ['30'] },
            { status: 'completed', versionCodes: ['17'] },
          ],
        },
      };
    });
    expect(await play.productionVersionCode()).toBe(17);
  });
  it('waits for the universal APK and saves the exact bytes', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'mobile-nightly-'));
    let checks = 0;
    const { play } = client(({ path }) => {
      if (path.endsWith(':download')) return { data: Buffer.from('apk') };
      checks += 1;
      if (checks === 1) return { status: 404 };
      return {
        data: {
          generatedApks: [
            {
              certificateSha256Hash: certificate,
              generatedUniversalApk: { downloadId: 'D' },
            },
          ],
        },
      };
    });
    try {
      const output = join(folder, 'a.apk');
      expect(await play.downloadUniversalApk({ versionCode: 20, output })).toEqual({ certificate });
      expect(readFileSync(output, 'utf8')).toBe('apk');
      expect(checks).toBe(2);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  it('reads the certificate hash in hex or base64', () => {
    const base64 = Buffer.from(certificate, 'hex').toString('base64');
    for (const value of [certificate, certificate.toUpperCase().match(/../g).join(':'), base64])
      expect(normalizeCertificate(value)).toBe(certificate);
    expect(() => normalizeCertificate('nope')).toThrow('unreadable');
  });
});

describe('App Store Connect client', () => {
  it('signs a short-lived token Apple can verify', () => {
    const now = 1_800_000_000_000;
    const [header, payload, signature] = appStoreToken({ ...credentials, now }).split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    expect(claims).toMatchObject({ iss: 'ISSUER', aud: 'appstoreconnect-v1' });
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(1200);
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${payload}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });
  const run = async ({ states = ['VALID'], review = {}, groups = [] }) => {
    let read = 0;
    const { calls, fetcher } = server(({ path, method }) => {
      if (path === '/v1/builds') {
        const state = states[Math.min(read, states.length - 1)];
        read += 1;
        return { data: { data: [{ id: 'B', attributes: { processingState: state } }] } };
      }
      if (path.endsWith('/betaBuildLocalizations') && method === 'GET')
        return { data: { data: [{ id: 'L', attributes: { locale: 'en-US' } }] } };
      if (path === '/v1/betaGroups')
        return { data: { data: method === 'GET' ? groups : { id: 'NEW' } } };
      if (path === '/v1/betaAppReviewSubmissions' && method === 'GET')
        return { data: { data: [] } };
      if (path === '/v1/betaAppReviewSubmissions')
        return {
          data: { data: { attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } },
          ...review,
        };
      return { status: 204 };
    });
    const store = appStoreClient({ appId: 'A', credentials, fetcher, wait: async () => {} });
    const result = await store.distribute({
      version: '1.8.0',
      buildNumber: 19,
      notes: { en: 'EN', zh: 'ZH' },
      groupName: 'Nightly',
    });
    return { calls, result };
  };
  it('waits for processing, writes both notes, creates the group and asks for review', async () => {
    const { calls, result } = await run({ states: ['PROCESSING', 'VALID'] });
    expect(result.review).toBe('WAITING_FOR_REVIEW');
    expect(calls.filter((call) => call.path === '/v1/builds')).toHaveLength(2);
    expect(calls.find((call) => call.method === 'PATCH').body.data.attributes.whatsNew).toBe('EN');
    expect(
      calls.find((call) => call.path === '/v1/betaBuildLocalizations').body.data.attributes,
    ).toEqual({ locale: 'zh-Hans', whatsNew: 'ZH' });
    expect(calls.some((call) => call.path === '/v1/betaGroups/NEW/relationships/builds')).toBe(
      true,
    );
  });
  it('reports a review Apple refuses without failing the delivery', async () => {
    const { result } = await run({ review: { status: 422, data: { errors: [] } } });
    expect(result.review).toMatch(/^NOT_SUBMITTED/);
  });
  it('stops on an invalid build and on an internal group of the same name', async () => {
    await expect(run({ states: ['INVALID'] })).rejects.toThrow('INVALID');
    const internal = { id: 'G', attributes: { name: 'Nightly', isInternalGroup: true } };
    await expect(run({ groups: [internal] })).rejects.toThrow('internal');
  });
});

describe('mobile nightly workflow', () => {
  it('submits as the store app that EAS builds', () => {
    const eas = JSON.parse(
      readFileSync(new URL('../../apps/mobile/eas.json', import.meta.url), 'utf8'),
    );
    expect(workflow.env.DEEPSEEKBOT_APP_VARIANT).toBe(
      eas.build['store-test'].env.DEEPSEEKBOT_APP_VARIANT,
    );
  });
  it('runs from main only, can be paused and keeps every job in the guarded Environment', () => {
    expect(workflow.on.pull_request).toBeUndefined();
    expect(workflow.on.push).toBeUndefined();
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.plan.if).toContain("github.ref == 'refs/heads/main'");
    expect(workflow.jobs.plan.if).toContain("vars.RELEASE_TRAIN_MOBILE != 'paused'");
    for (const job of Object.values(workflow.jobs)) expect(job.environment).toBe('mobile-nightly');
  });
  it('gives each credential only to the steps that use it', () => {
    const jobsWith = (text) =>
      Object.entries(workflow.jobs)
        .filter(([, job]) => JSON.stringify(job).includes(text))
        .map(([name]) => name);
    expect(jobsWith('"id-token":"write"')).toEqual(['android', 'stable-apk']);
    expect(jobsWith('"contents":"write"')).toEqual(['record', 'stable-apk']);
    expect(jobsWith('ASC_API_PRIVATE_KEY')).toEqual(['plan', 'ios']);
  });
});
