import { afterEach, describe, expect, it } from 'vitest';

import type { ChannelMessage } from '../../core/src/channels/channel.js';
import {
  budgetChannelTimeline,
  pageChannelTimeline,
  type ChannelTimelineRequest,
} from '../../core/src/channels/timeline.js';
import { createHostClient, type HostClient } from '../src/client';
import { loadApproval, loadGrantRequest } from '../src/requests';
import { FakeHost } from './fake-host';

const ref = { channelId: 'dm:helper', messageId: 'request', botSlug: 'helper' };
const LARGE = 300 * 1024;

let client: HostClient | undefined;
afterEach(() => client?.stop());

const message = (id: string, extra: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id,
  at: '2026-12-22T00:00:00.000Z',
  author: { kind: 'bot', slug: 'helper' },
  body: id,
  ...extra,
});
const approval = (input = '{}') =>
  message('request', {
    toolApprovalRequest: {
      sessionId: 's1',
      callId: 'c1',
      toolName: 'bash',
      role: 'orchestrator',
      cwd: '/qa',
      input,
    },
  });
const decision = message('decision', {
  author: { kind: 'human' },
  toolApprovalDecision: { requestMessageId: 'request', outcome: 'rejected' },
});
const large = (id: string) => message(id, { body: 'x'.repeat(LARGE) });

function host(
  messages: ChannelMessage[],
  answer = (request: ChannelTimelineRequest) => {
    const page = pageChannelTimeline(ref.channelId, messages, request);
    return page && budgetChannelTimeline(ref.channelId, page, request);
  },
) {
  const fake = new FakeHost();
  const requests: ChannelTimelineRequest[] = [];
  fake.answers.set('channelTimeline', (args) => {
    requests.push(args);
    return { ok: true, value: { page: answer(args), revision: messages.length } };
  });
  fake.answers.set('toolApprovalStatus', () => ({ ok: true, value: { status: 'expired' } }));
  client = createHostClient({
    routes: ['https://studio.tailnet-example.ts.net'],
    credential: fake.credential,
    carrier: fake.carrier,
    timeoutMs: 2000,
  });
  return { client, requests };
}

describe('finding a decision behind the page byte budget', () => {
  it.each([
    ['a large message sits in between', [approval(), large('between'), decision]],
    ['the request itself is large', [approval('x'.repeat(LARGE)), message('between'), decision]],
    ['several large messages sit in between', [approval(), large('a'), large('b'), decision]],
  ])('shows an approval as decided when %s', async (_name, messages) => {
    const { client } = host(messages);
    expect(await loadApproval(client, ref)).toMatchObject({
      status: 'decided',
      outcome: 'rejected',
    });
  });

  it('shows a folder request as decided behind a large message', async () => {
    const { client } = host([
      message('request', { grantRequest: true }),
      large('between'),
      message('resolution', {
        grantRequestResolution: { requestMessageId: 'request', grantId: 'g1' },
      }),
    ]);
    expect(await loadGrantRequest(client, ref)).toMatchObject({ status: 'decided' });
  });

  it('reads no further when the folder request is already resolved', async () => {
    const { client, requests } = host([
      message('request', { grantRequest: true, grantRequestResolved: true }),
      large('between'),
    ]);
    expect(await loadGrantRequest(client, ref)).toMatchObject({ status: 'decided' });
    expect(requests).toHaveLength(1);
  });

  it('stops once the decision is found', async () => {
    const { client, requests } = host([approval(), decision, large('after'), large('last')]);
    await loadApproval(client, ref);
    expect(requests).toHaveLength(1);
  });

  it('reads at most 50 newer messages', async () => {
    const small = Array.from({ length: 48 }, (_, index) => message(`m${index}`));
    const outside = host([approval(), large('a'), ...small, message('b'), decision]);
    expect(await loadApproval(outside.client, ref)).toMatchObject({ status: 'expired' });
    outside.client.stop();
    const inside = host([approval(), large('a'), ...small, decision]);
    expect(await loadApproval(inside.client, ref)).toMatchObject({ status: 'decided' });
  });

  it('stops when the Host repeats a page', async () => {
    const page = pageChannelTimeline(ref.channelId, [approval(), message('between')], {
      direction: 'around',
      around: 'request',
    })!;
    const { client, requests } = host([], () => ({ ...page, hasNewer: true }));
    expect(await loadApproval(client, ref)).toMatchObject({ status: 'expired' });
    expect(requests).toHaveLength(2);
  });
});
