#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://opencode.ai/inference/go/v1';
export const QUOTA_TITLE = 'Model quota used up';
const NOT_PRODUCT = 'This is not a product failure.';

const refused = (state, title, message) => ({
  state,
  title,
  message: `${message} ${NOT_PRODUCT}`,
});

async function usedUp(headers, request) {
  const response = await request(`${BASE}/usage`, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) return [];
  const { usage } = await response.json();
  return Object.entries(usage)
    .filter(([, meter]) => meter.status === 'rate-limited')
    .map(([name, { resetsAt }]) => ({ name, resetsAt }));
}

export async function modelStatus({ key, model = 'deepseek-v4.1-flash', request = fetch }) {
  const headers = { authorization: `Bearer ${key}` };
  try {
    const response = await request(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'x-opencode-session': randomUUID(),
      },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
      signal: AbortSignal.timeout(60_000),
    });
    if (response.ok) return { state: 'ok' };
    const { status } = response;
    if (status === 401 || status === 403)
      return refused(
        'account',
        'Model key refused',
        `OpenCode Go answered ${status}: OPENCODE_GO_API_KEY is wrong or its subscription has ended.`,
      );
    if (status === 429) {
      const meters = await usedUp(headers, request);
      const until = meters
        .map(({ resetsAt }) => resetsAt)
        .sort()
        .at(-1);
      if (until)
        return {
          ...refused(
            'quota',
            QUOTA_TITLE,
            `The OpenCode Go ${meters.map(({ name }) => name).join(' and ')} quota is used up until ${until}.`,
          ),
          until,
        };
    }
    return refused('service', 'Model service unavailable', `OpenCode Go answered ${status}.`);
  } catch (error) {
    return refused(
      'service',
      'Model service unavailable',
      `OpenCode Go could not be reached (${error.name}).`,
    );
  }
}

export function announce({ title, message }) {
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error title=${title}::${message}`);
  else console.error(`${title}: ${message}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const status = await modelStatus({ key: process.env.OPENCODE_GO_API_KEY });
  if (status.state === 'ok') console.log('OpenCode Go answers.');
  else {
    announce(status);
    process.exitCode = 1;
  }
}
