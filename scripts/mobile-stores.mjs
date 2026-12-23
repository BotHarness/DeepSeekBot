import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

const PLAY = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const APP_STORE = 'https://api.appstoreconnect.apple.com';
const MINUTE = 60_000;

export async function poll(read, { attempts, interval = MINUTE, wait = delay, what }) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const value = await read();
    if (value !== undefined) return value;
    if (attempt < attempts) await wait(interval);
  }
  throw new Error(`${what} was not ready after ${attempts} checks`);
}

async function request(fetcher, url, { token, method = 'GET', body }) {
  const response = await fetcher(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10 * MINUTE),
  });
  if (response.ok) return response;
  const error = new Error(
    `${method} ${new URL(url).pathname} answered ${response.status}: ${(await response.text()).slice(0, 2000)}`,
  );
  error.status = response.status;
  throw error;
}

async function json(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

export async function fileSha256(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

export function playClient({ token, packageName, fetcher = fetch, wait = delay }) {
  const base = `${PLAY}/${packageName}`;
  const call = async (path, options) =>
    json(await request(fetcher, `${base}${path}`, { token, ...options }));

  async function withEdit(work) {
    const { id } = await call('/edits', { method: 'POST', body: {} });
    let committed = false;
    try {
      return await work(id, async () => {
        await call(`/edits/${id}:commit`, { method: 'POST' });
        committed = true;
      });
    } finally {
      if (!committed) await call(`/edits/${id}`, { method: 'DELETE' }).catch(() => {});
    }
  }

  return {
    hasBundle: (versionCode) =>
      withEdit(async (id) =>
        ((await call(`/edits/${id}/bundles`)).bundles ?? []).some(
          (bundle) => String(bundle.versionCode) === String(versionCode),
        ),
      ),
    productionVersionCode: () =>
      withEdit(async (id) => {
        const { releases = [] } = await call(`/edits/${id}/tracks/production`);
        const codes = releases
          .filter((release) => release.status === 'completed')
          .flatMap((release) => release.versionCodes ?? [])
          .map(Number);
        return codes.length > 0 ? Math.max(...codes) : undefined;
      }),
    releaseToInternal: ({ versionCode, name, notes }) =>
      withEdit(async (id, commit) => {
        await call(`/edits/${id}/tracks/internal`, {
          method: 'PUT',
          body: {
            track: 'internal',
            releases: [
              {
                name,
                versionCodes: [String(versionCode)],
                status: 'completed',
                releaseNotes: [
                  { language: 'en-US', text: notes.en },
                  { language: 'zh-CN', text: notes.zh },
                ],
              },
            ],
          },
        });
        await commit();
      }),
    async downloadUniversalApk({ versionCode, output }) {
      const signed = await poll(
        async () => {
          try {
            const { generatedApks = [] } = await call(`/generatedApks/${versionCode}`);
            const found = generatedApks.filter((entry) => entry.generatedUniversalApk?.downloadId);
            return found.length > 0 ? found : undefined;
          } catch (error) {
            if (error.status === 404) return undefined;
            throw error;
          }
        },
        { attempts: 30, wait, what: `The universal APK of ${versionCode}` },
      );
      if (signed.length !== 1)
        throw new Error(`Play lists ${signed.length} signing keys for ${versionCode}, expected 1`);
      const [{ certificateSha256Hash, generatedUniversalApk }] = signed;
      const response = await request(
        fetcher,
        `${base}/generatedApks/${versionCode}/downloads/${generatedUniversalApk.downloadId}:download?alt=media`,
        { token },
      );
      await pipeline(Readable.fromWeb(response.body), createWriteStream(output));
      return { certificate: normalizeCertificate(certificateSha256Hash) };
    },
  };
}

export function normalizeCertificate(value) {
  const compact = value.replaceAll(':', '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(compact)) return compact;
  const decoded = Buffer.from(value, 'base64').toString('hex');
  if (/^[0-9a-f]{64}$/.test(decoded)) return decoded;
  throw new Error('Play returned an unreadable signing certificate hash');
}

export function appStoreToken({ keyId, issuerId, privateKey, now = Date.now() }) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const issued = Math.floor(now / 1000);
  const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({
    iss: issuerId,
    iat: issued,
    exp: issued + 600,
    aud: 'appstoreconnect-v1',
  })}`;
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: createPrivateKey(privateKey),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${unsigned}.${signature}`;
}

export function appStoreClient({ appId, credentials, fetcher = fetch, wait = delay }) {
  const call = async (path, options) =>
    json(
      await request(fetcher, `${APP_STORE}${path}`, {
        token: appStoreToken(credentials),
        ...options,
      }),
    );

  async function findBuild({ version, buildNumber }) {
    const query = new URLSearchParams({
      'filter[app]': appId,
      'filter[version]': String(buildNumber),
      'filter[preReleaseVersion.version]': version,
    });
    return (await call(`/v1/builds?${query}`)).data[0];
  }

  async function group(name) {
    const query = new URLSearchParams({ 'filter[app]': appId, 'filter[name]': name });
    const existing = (await call(`/v1/betaGroups?${query}`)).data.find(
      (entry) => entry.attributes.name === name,
    );
    if (existing?.attributes.isInternalGroup)
      throw new Error(`TestFlight group ${name} is internal, expected an external group`);
    if (existing) return existing;
    const created = await call('/v1/betaGroups', {
      method: 'POST',
      body: {
        data: {
          type: 'betaGroups',
          attributes: { name },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      },
    });
    return created.data;
  }

  async function writeNotes(build, notes) {
    const { data } = await call(`/v1/builds/${build}/betaBuildLocalizations`);
    for (const [locale, whatsNew] of [
      ['en-US', notes.en],
      ['zh-Hans', notes.zh],
    ]) {
      const existing = data.find((entry) => entry.attributes.locale === locale);
      if (existing)
        await call(`/v1/betaBuildLocalizations/${existing.id}`, {
          method: 'PATCH',
          body: {
            data: { type: 'betaBuildLocalizations', id: existing.id, attributes: { whatsNew } },
          },
        });
      else
        await call('/v1/betaBuildLocalizations', {
          method: 'POST',
          body: {
            data: {
              type: 'betaBuildLocalizations',
              attributes: { locale, whatsNew },
              relationships: { build: { data: { type: 'builds', id: build } } },
            },
          },
        });
    }
  }

  async function submitForReview(build) {
    const query = new URLSearchParams({ 'filter[build]': build });
    const [current] = (await call(`/v1/betaAppReviewSubmissions?${query}`)).data;
    if (current) return current.attributes.betaReviewState;
    try {
      const { data } = await call('/v1/betaAppReviewSubmissions', {
        method: 'POST',
        body: {
          data: {
            type: 'betaAppReviewSubmissions',
            relationships: { build: { data: { type: 'builds', id: build } } },
          },
        },
      });
      return data.attributes.betaReviewState;
    } catch (error) {
      if (![409, 422].includes(error.status)) throw error;
      return `NOT_SUBMITTED: ${error.message}`;
    }
  }

  return {
    hasBuild: async (identity) => (await findBuild(identity)) !== undefined,
    async distribute({ version, buildNumber, notes, groupName }) {
      const build = await poll(
        async () => {
          const found = await findBuild({ version, buildNumber });
          const state = found?.attributes.processingState;
          if (state === 'FAILED' || state === 'INVALID')
            throw new Error(`App Store Connect marked build ${buildNumber} ${state}`);
          return state === 'VALID' ? found : undefined;
        },
        { attempts: 60, wait, what: `TestFlight build ${version} (${buildNumber})` },
      );
      await writeNotes(build.id, notes);
      const target = await group(groupName);
      await call(`/v1/betaGroups/${target.id}/relationships/builds`, {
        method: 'POST',
        body: { data: [{ type: 'builds', id: build.id }] },
      });
      return { review: await submitForReview(build.id) };
    },
  };
}
