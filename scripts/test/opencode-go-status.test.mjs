import { describe, expect, it } from 'vitest';

import { modelStatus, QUOTA_TITLE } from '../opencode-go-status.mjs';

const answer = (status, body = {}) => new Response(JSON.stringify(body), { status });
const meter = (status, resetsAt) => ({ status, percent: 1, resetsAt });
const status = (chat, usage) =>
  modelStatus({
    key: 'k',
    request: async (url) => (url.endsWith('/usage') ? usage : chat),
  });

describe('why the model cannot be used', () => {
  it('is nothing when the model answers', async () => {
    expect(await status(answer(200))).toEqual({ state: 'ok' });
  });

  it('is the quota, until the last used-up window resets', async () => {
    const usage = {
      rolling: meter('rate-limited', '2027-01-10T05:00:00.000Z'),
      weekly: meter('rate-limited', '2027-01-11T00:00:00.000Z'),
      monthly: meter('ok', '2027-01-20T00:00:00.000Z'),
    };
    expect(await status(answer(429), answer(200, { usage }))).toMatchObject({
      state: 'quota',
      title: QUOTA_TITLE,
      until: '2027-01-11T00:00:00.000Z',
      message: expect.stringMatching(/rolling and weekly.*until 2027-01-11T00:00:00\.000Z/u),
    });
  });

  it('is the service when it limits requests while quota is left', async () => {
    const usage = { rolling: meter('ok', '2027-01-10T05:00:00.000Z') };
    expect((await status(answer(429), answer(200, { usage }))).state).toBe('service');
    expect((await status(answer(503))).state).toBe('service');
    const request = async () => {
      throw new TypeError('fetch failed');
    };
    expect((await modelStatus({ key: 'k', request })).state).toBe('service');
  });

  it('is the key when the service refuses it', async () => {
    expect((await status(answer(401))).state).toBe('account');
    expect((await status(answer(403))).state).toBe('account');
  });
});
