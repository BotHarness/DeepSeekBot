import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachOperationalModule } from '../src/database/owner.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import type { MessagingInboundEvent } from '../src/messaging/provider.js';
import type { BotHarnessCore } from '../src/plugin.js';
import { fingerprint, fixture as approvalFixture } from './lark-approval-fixtures.js';
import { fixture as questionFixture } from './lark-question-fixtures.js';
import { placeGroupSource } from './messaging-group-source.js';

afterEach(() => {
  vi.useRealTimers();
});

type Subject = {
  core: BotHarnessCore;
  approved: { id: string; revision: number };
  target: { actorId: string; conversationId: string; messageId: string; botId: string };
  providerId: string;
  fingerprint: string;
  abort: AbortController;
  afterCall?: () => void;
};
type Row = { name: string; arrange?: (s: Subject) => unknown };

const sql = (s: Subject, statement: string, ...values: (string | number)[]) =>
  attachOperationalModule(s.core.operationalDatabase, 'messaging').transaction((db) =>
    db.prepare(statement).run(...values),
  );
const cloneBinding = (s: Subject, id: string) =>
  attachOperationalModule(s.core.operationalDatabase, 'messaging').transaction((db) => {
    const row = db.prepare('SELECT * FROM messaging_bindings').get() as {
      [column: string]: string | number | null;
    };
    const next = { ...row, id, account_ref: 'lark-other', fingerprint: 'c'.repeat(64) };
    const columns = Object.keys(next);
    db.prepare(
      `INSERT INTO messaging_bindings (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...(Object.values(next) as (string | number | null)[]));
  });
const clonePairing = (
  s: Subject,
  id: string,
  over: { bot?: string; binding?: string; actor?: string },
) => {
  attachOperationalModule(s.core.operationalDatabase, 'messaging').transaction((db) => {
    const row = db.prepare('SELECT * FROM messaging_pairings WHERE id = ?').get(s.approved.id) as {
      [column: string]: string | number | null;
    };
    const body = JSON.parse(String(row['body'])) as Record<string, unknown>;
    const next = {
      ...row,
      id,
      bot_slug: over.bot ?? row['bot_slug']!,
      binding_id: over.binding ?? row['binding_id']!,
      actor_id: over.actor ?? row['actor_id']!,
      body: JSON.stringify({
        ...body,
        id,
        botSlug: over.bot ?? body['botSlug'],
        bindingId: over.binding ?? body['bindingId'],
        actorId: over.actor ?? body['actorId'],
      }),
    };
    const columns = Object.keys(next);
    db.prepare(
      `INSERT INTO messaging_pairings (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...(Object.values(next) as (string | number | null)[]));
  });
};
const pairingField = (s: Subject, path: string, json: string) =>
  sql(
    s,
    `UPDATE messaging_pairings SET body = json_set(body, '${path}', json(?)) WHERE id = ?`,
    json,
    s.approved.id,
  );
const revoke = (s: Subject) =>
  s.core.externalMessaging.pairing.review('ada', {
    kind: 'revoke',
    id: s.approved.id,
    expectedRevision: 2,
  });

const rows: Row[] = [
  { name: 'authorized actor' },
  { name: 'unauthorized actor', arrange: (s) => (s.target.actorId = 'ou_mallory') },
  { name: 'revoked pairing', arrange: revoke },
  { name: 'stale pairing revision', arrange: (s) => pairingField(s, '$.revision', '3') },
  {
    name: 'pairing expired or unavailable',
    arrange: (s) =>
      sql(s, "UPDATE messaging_pairings SET status = 'pending' WHERE id = ?", s.approved.id),
  },
  { name: 'capability withdrawn', arrange: (s) => pairingField(s, '$.capabilities', '[]') },
  {
    name: 'stale route revision',
    arrange: async (s) => {
      await s.core.externalMessaging.approvals.setRoute('ada', undefined, 1);
      await s.core.externalMessaging.approvals.setRoute('ada', s.approved.id, 2);
    },
  },
  {
    name: 'route off',
    arrange: (s) => s.core.externalMessaging.approvals.setRoute('ada', undefined, 1),
  },
  { name: 'event fingerprint changed', arrange: (s) => (s.fingerprint = 'b'.repeat(64)) },
  {
    name: 'binding fingerprint changed',
    arrange: (s) => sql(s, 'UPDATE messaging_bindings SET fingerprint = ?', 'b'.repeat(64)),
  },
  { name: 'another provider', arrange: (s) => (s.providerId = 'dsh-im/other') },
  { name: 'another account', arrange: (s) => (s.target.botId = 'lark-other') },
  {
    name: 'pairing of another Bot',
    arrange: (s) => {
      s.core.registry.create({ slug: 'bea', displayName: 'Bea' });
      clonePairing(s, 'pairing-bea', { bot: 'bea', actor: 'ou_mallory' });
      s.target.actorId = 'ou_mallory';
    },
  },
  {
    name: 'pairing on another binding',
    arrange: (s) => {
      cloneBinding(s, 'other-binding');
      clonePairing(s, 'pairing-binding', { binding: 'other-binding', actor: 'ou_mallory' });
      s.target.actorId = 'ou_mallory';
    },
  },
  {
    name: 'another paired actor on this binding',
    arrange: (s) => {
      clonePairing(s, 'pairing-carol', { actor: 'ou_carol' });
      s.target.actorId = 'ou_carol';
    },
  },
  {
    name: 'grant revoked, another paired actor acts',
    arrange: (s) => {
      clonePairing(s, 'pairing-carol', { actor: 'ou_carol' });
      pairingField(s, '$.status', '"revoked"');
      s.target.actorId = 'ou_carol';
    },
  },
  {
    name: 'grant moved to another binding, another paired actor acts',
    arrange: (s) => {
      clonePairing(s, 'pairing-carol', { actor: 'ou_carol' });
      cloneBinding(s, 'other-binding');
      pairingField(s, '$.bindingId', '"other-binding"');
      sql(
        s,
        "UPDATE messaging_pairings SET binding_id = 'other-binding' WHERE id = ?",
        s.approved.id,
      );
      s.target.actorId = 'ou_carol';
    },
  },
  { name: 'copied into another conversation', arrange: (s) => (s.target.conversationId = 'oc_x') },
  { name: 'another message', arrange: (s) => (s.target.messageId = 'om_other') },
  {
    name: 'pairing moved to another conversation',
    arrange: (s) => pairingField(s, '$.conversationId', '"oc_moved"'),
  },
  {
    name: 'binding disabled',
    arrange: (s) => sql(s, 'UPDATE messaging_bindings SET enabled = 0, enabled_inherited = 0'),
  },
  {
    name: 'binding revoked',
    arrange: (s) =>
      sql(s, 'UPDATE messaging_bindings SET revoked_at = ?', '2026-01-01T00:00:00.000Z'),
  },
  {
    name: 'binding of another Bot',
    arrange: (s) => sql(s, "UPDATE messaging_bindings SET bot_slug = 'bea'"),
  },
  { name: 'Bot paused', arrange: (s) => s.core.registry.setPaused('ada', true) },
  {
    name: 'management person with a sender block',
    arrange: (s) =>
      sql(
        s,
        'INSERT INTO messaging_sender_blocks (bot_slug, fingerprint, actor_id, revision, body) VALUES (?, ?, ?, 1, ?)',
        'ada',
        fingerprint,
        s.target.actorId,
        JSON.stringify({
          botSlug: 'ada',
          bindingId: s.core.externalMessaging.pairing.list('ada')[0]!.bindingId,
          fingerprint,
          actorId: s.target.actorId,
          revision: 1,
          blockedAt: '2026-01-01T00:00:00.000Z',
          blockedBy: 'authenticated-web',
        }),
      ),
  },
  { name: 'aborted', arrange: (s) => s.abort.abort() },
  {
    name: 'revoked between callback and commit',
    arrange: (s) => {
      s.afterCall = () => void revoke(s);
    },
  },
  {
    name: 'route changed between callback and commit',
    arrange: (s) => {
      s.afterCall = () =>
        sql(
          s,
          "UPDATE messaging_approval_routes SET revision = revision + 1, body = json_set(body, '$.revision', revision + 1) WHERE bot_slug = 'ada'",
        );
    },
  },
];

const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
async function outcome<T>(promise: Promise<T>) {
  return Promise.race([promise, pause().then(() => 'waiting' as const)]);
}
async function attempt<T>(call: () => Promise<T>, s: Subject) {
  let result: unknown;
  try {
    const running = call();
    s.afterCall?.();
    result = await running;
  } catch (error) {
    result = { threw: error instanceof Error ? error.message : String(error) };
  }
  await pause();
  return result;
}
const subject = (f: {
  core: BotHarnessCore;
  approved: { id: string; revision: number };
}): Subject => ({
  core: f.core,
  approved: f.approved,
  target: {
    actorId: 'ou_alice',
    conversationId: 'oc_private',
    messageId: 'om_card',
    botId: 'lark-qa',
  },
  providerId: 'dsh-im/feishu',
  fingerprint,
  abort: new AbortController(),
});
const inbound = (s: Subject, text: string): MessagingInboundEvent => ({
  version: 1,
  channel: 'feishu',
  botId: s.target.botId,
  fingerprint: s.fingerprint,
  eventId: 'event-text',
  messageId: 'om_in',
  actor: { kind: 'user', id: s.target.actorId, name: 'Someone' },
  conversation: {
    kind: s.target.conversationId === 'oc_team' ? 'group' : 'dm',
    id: s.target.conversationId,
  },
  mentions: [],
  mentionedAccount: false,
  at: new Date().toISOString(),
  text,
  reply: {
    messageId: 'om_in',
    conversationId: s.target.conversationId,
    actorId: s.target.actorId,
    parentId: s.target.messageId,
  },
  replay: { kind: 'provider-redelivery', resumeCursor: false, gapPossible: true },
});

async function approvalCase(
  arrange: Row['arrange'],
  options: {
    group?: boolean;
    action?: 'allowed-once' | 'rejected';
    rules?: boolean;
    allOpaque?: boolean;
  } = {},
) {
  const f = await approvalFixture(false, options.rules ?? false, options.allOpaque ?? false);
  const s = subject(f);
  if (options.group) {
    placeGroupSource(f.core, {
      channelId: 'dm-ada',
      fingerprint,
      conversationId: 'oc_team',
      messageId: 'om_team_ask',
    });
    s.target.conversationId = 'oc_team';
    sql(s, 'UPDATE messaging_bindings SET group_interactions = 1');
  }
  const pending = await f.start();
  await vi.waitFor(() =>
    expect(f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]?.delivery).toBe('sent'),
  );
  const observe = async (result: unknown) => ({
    result,
    answer: await outcome(pending.answer),
    request: f.owner.status('ada', pending.delivery.id),
    rules: f.core.toolRules.list('ada').map((rule) => ({
      kind: rule.kind,
      revoked: rule.revokedAt !== undefined,
      actor: rule.externalCreator?.actorId,
    })),
    decisions: f.core.channels.readMessages('dm-ada').flatMap((message) =>
      message.toolApprovalDecision
        ? [
            {
              outcome: message.toolApprovalDecision.outcome,
              actor: message.toolApprovalDecision.actor?.actorId,
              conversation: message.toolApprovalDecision.actor?.conversationId,
            },
          ]
        : [],
    ),
  });
  const act = () =>
    f.core.externalMessaging.approvals.action(
      s.providerId,
      {
        version: 1,
        channel: 'feishu',
        botId: s.target.botId,
        fingerprint: s.fingerprint,
        actorId: s.target.actorId,
        conversationId: s.target.conversationId,
        messageId: s.target.messageId,
        requestId: pending.delivery.id,
        action: options.action ?? 'allowed-once',
      },
      s.abort.signal,
    );
  const rule = (
    action: 'preview-exact' | 'confirm-exact' | 'confirm-all-opaque' | 'cancel-rule',
    confirmationId?: string,
  ) =>
    f.core.externalMessaging.approvals.action(
      s.providerId,
      {
        kind: 'approval-rule',
        version: 1,
        channel: 'feishu',
        botId: s.target.botId,
        fingerprint: s.fingerprint,
        actorId: s.target.actorId,
        conversationId: s.target.conversationId,
        messageId: s.target.messageId,
        requestId: pending.delivery.id,
        action,
        ...(confirmationId ? { confirmationId } : {}),
      },
      s.abort.signal,
    );
  return { f, s, pending, observe, act, rule, arrange: async () => arrange?.(s) };
}

describe('approval card authority', () => {
  it.each(rows)('DM: $name', async ({ arrange }) => {
    const c = await approvalCase(arrange);
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it.each(rows)('group: $name', async ({ arrange }) => {
    const c = await approvalCase(arrange, { group: true });
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it.each([
    { name: 'group interactions turned off after delivery', binding: 0 },
    { name: 'group interactions on', binding: 1 },
  ])('group: $name', async ({ binding }) => {
    const c = await approvalCase(
      (s) => sql(s, 'UPDATE messaging_bindings SET group_interactions = ?', binding),
      { group: true },
    );
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it("group: the acting person's pairing re-reviewed between callback and commit", async () => {
    const c = await approvalCase(
      (s) => {
        clonePairing(s, 'pairing-carol', { actor: 'ou_carol' });
        s.target.actorId = 'ou_carol';
        s.afterCall = () =>
          sql(
            s,
            "UPDATE messaging_pairings SET body = json_set(body, '$.revision', 7) WHERE id = 'pairing-carol'",
          );
      },
      { group: true },
    );
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it('DM callback cannot settle a group delivery', async () => {
    const c = await approvalCase((s) => (s.target.conversationId = 'oc_private'), { group: true });
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it('a capability for reject does not allow', async () => {
    const c = await approvalCase((s) => pairingField(s, '$.capabilities', '["reject"]'));
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it('a capability for reject rejects', async () => {
    const c = await approvalCase((s) => pairingField(s, '$.capabilities', '["reject"]'), {
      action: 'rejected',
    });
    await c.arrange();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it('a replayed callback settles nothing again', async () => {
    const c = await approvalCase(undefined);
    const first = await attempt(c.act, c.s);
    const second = await attempt(c.act, c.s);
    expect(await c.observe([first, second])).toMatchSnapshot();
  });

  it('an expired request is refused', async () => {
    const c = await approvalCase(undefined);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 60 * 60 * 1000 });
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it('a closed owner is refused', async () => {
    const c = await approvalCase(undefined);
    c.f.owner.close();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });
});

describe('approval text authority', () => {
  it.each(rows)('$name', async ({ arrange }) => {
    const f = await approvalFixture(false, false, false, false, true, true);
    const s = subject(f);
    const pending = await f.start();
    await vi.waitFor(() =>
      expect(f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]?.delivery).toBe(
        'sent',
      ),
    );
    s.target.messageId =
      f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]!.receipt!.messageId;
    const { createApprovalText } = await import('../src/messaging/interactions/approval-text.js');
    const text = createApprovalText({
      database: attachOperationalModule(f.core.operationalDatabase, 'messaging'),
      approvals: f.core.externalMessaging.approvals,
    });
    await arrange?.(s);
    const result = await attempt(() => text(s.providerId, inbound(s, '允许'), s.abort.signal), s);
    expect({
      result,
      answer: await outcome(pending.answer),
      request: f.owner.status('ada', pending.delivery.id),
    }).toMatchSnapshot();
  });
});

describe('standing rule authority', () => {
  async function previewed(arrange?: Row['arrange']) {
    const c = await approvalCase(arrange, { rules: true });
    await attempt(() => c.rule('preview-exact'), c.s);
    await vi.waitFor(() =>
      expect(
        c.f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]?.ruleConfirmation
          ?.presented,
      ).toBe(true),
    );
    const nonce =
      c.f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]!.ruleConfirmation!.id;
    return { ...c, nonce };
  }
  const confirmation = (s: Subject, path: string, json: string) =>
    sql(
      s,
      `UPDATE messaging_approval_deliveries SET body = json_set(body, '$.ruleConfirmation.${path}', json(?))`,
      json,
    );

  it.each(rows)('preview: $name', async ({ arrange }) => {
    const c = await approvalCase(arrange, { rules: true });
    await c.arrange();
    expect(await c.observe(await attempt(() => c.rule('preview-exact'), c.s))).toMatchSnapshot();
  });

  it.each(rows)('confirm: $name', async ({ arrange }) => {
    const c = await previewed(arrange);
    await c.arrange();
    expect(
      await c.observe(await attempt(() => c.rule('confirm-exact', c.nonce), c.s)),
    ).toMatchSnapshot();
  });

  it.each<Row & { nonce?: string; action?: 'confirm-all-opaque' | 'cancel-rule' }>([
    { name: 'another nonce', nonce: '11111111-1111-4111-8111-111111111111' },
    { name: 'another kind', action: 'confirm-all-opaque' },
    { name: 'not presented', arrange: (s) => confirmation(s, 'presented', 'false') },
    { name: 'scope changed', arrange: (s) => confirmation(s, 'scopeKey', '"other"') },
    { name: 'second step by another actor', arrange: (s) => (s.target.actorId = 'ou_carol') },
    {
      name: 'second step by another paired actor',
      arrange: (s) => {
        clonePairing(s, 'pairing-carol', { actor: 'ou_carol' });
        s.target.actorId = 'ou_carol';
      },
    },
    {
      name: 'save-rules withdrawn',
      arrange: (s) => pairingField(s, '$.capabilities', '["approve","reject"]'),
    },
    {
      name: 'approve withdrawn',
      arrange: (s) => pairingField(s, '$.capabilities', '["reject","save-rules"]'),
    },
    {
      name: 'save-rules withdrawn between callback and commit',
      arrange: (s) => {
        s.afterCall = () => pairingField(s, '$.capabilities', '["approve","reject"]');
      },
    },
    {
      name: 'scope changed between callback and commit',
      arrange: (s) => {
        s.afterCall = () => confirmation(s, 'scopeKey', '"other"');
      },
    },
    {
      name: 'cancelled by another actor',
      action: 'cancel-rule',
      arrange: (s) => (s.target.actorId = 'ou_carol'),
    },
    { name: 'cancelled by the same actor', action: 'cancel-rule' },
  ])('$name', async ({ arrange, nonce, action }) => {
    const c = await previewed(arrange);
    await c.arrange();
    expect(
      await c.observe(
        await attempt(() => c.rule(action ?? 'confirm-exact', nonce ?? c.nonce), c.s),
      ),
    ).toMatchSnapshot();
  });

  it('an ordinary action is refused while a confirmation is open', async () => {
    const c = await previewed();
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });

  it.each([
    { name: 'without save-rules', capabilities: '["approve","reject"]' },
    { name: 'without approve', capabilities: '["reject","save-rules"]' },
  ])('preview $name', async ({ capabilities }) => {
    const c = await approvalCase((s) => pairingField(s, '$.capabilities', capabilities), {
      rules: true,
    });
    await c.arrange();
    expect(await c.observe(await attempt(() => c.rule('preview-exact'), c.s))).toMatchSnapshot();
  });

  it('a confirmation of another kind is refused where both kinds are offered', async () => {
    const c = await approvalCase(undefined, { rules: true, allOpaque: true });
    await attempt(() => c.rule('preview-exact'), c.s);
    await vi.waitFor(() =>
      expect(
        c.f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]?.ruleConfirmation
          ?.presented,
      ).toBe(true),
    );
    const nonce =
      c.f.core.externalMessaging.approvals.snapshot('ada').deliveries[0]!.ruleConfirmation!.id;
    expect(
      await c.observe(await attempt(() => c.rule('confirm-all-opaque', nonce), c.s)),
    ).toMatchSnapshot();
  });

  it('a group delivery offers no rule', async () => {
    const c = await approvalCase(undefined, { rules: true, group: true });
    expect(await c.observe(await attempt(() => c.rule('preview-exact'), c.s))).toMatchSnapshot();
  });

  it('a replayed confirmation saves one rule', async () => {
    const c = await previewed();
    const first = await attempt(() => c.rule('confirm-exact', c.nonce), c.s);
    const second = await attempt(() => c.rule('confirm-exact', c.nonce), c.s);
    expect(await c.observe([first, second])).toMatchSnapshot();
  });

  it.each<Row>([
    { name: 'unchanged' },
    { name: 'revoked pairing', arrange: revoke },
    {
      name: 'save-rules withdrawn',
      arrange: (s) => pairingField(s, '$.capabilities', '["approve","reject"]'),
    },
    {
      name: 'binding fingerprint changed',
      arrange: (s) => sql(s, 'UPDATE messaging_bindings SET fingerprint = ?', 'b'.repeat(64)),
    },
    {
      name: 'binding disabled',
      arrange: (s) => sql(s, 'UPDATE messaging_bindings SET enabled = 0, enabled_inherited = 0'),
    },
    { name: 'Bot paused', arrange: (s) => s.core.registry.setPaused('ada', true) },
    {
      name: 'approve withdrawn',
      arrange: (s) => pairingField(s, '$.capabilities', '["reject","save-rules"]'),
    },
    {
      name: 'binding of another Bot',
      arrange: (s) => {
        s.core.registry.create({ slug: 'bea', displayName: 'Bea' });
        sql(s, "UPDATE messaging_bindings SET bot_slug = 'bea'");
      },
    },
    {
      name: 'another platform',
      arrange: (s) => sql(s, "UPDATE messaging_bindings SET platform = 'slack'"),
    },
    {
      name: 'binding revoked',
      arrange: (s) =>
        sql(s, 'UPDATE messaging_bindings SET revoked_at = ?', '2026-01-01T00:00:00.000Z'),
    },
  ])('saved rule creator: $name', async ({ arrange }) => {
    const c = await previewed(arrange);
    await attempt(() => c.rule('confirm-exact', c.nonce), c.s);
    const creator = c.f.core.toolRules.list('ada')[0]!.externalCreator!;
    await c.arrange();
    let result: unknown;
    try {
      result = c.f.core.externalMessaging.toolRuleCreatorAuthorized('ada', creator);
    } catch (error) {
      result = { threw: (error as Error).message };
    }
    expect(result).toMatchSnapshot();
  });
});

describe('question authority', () => {
  async function questionCase(group: boolean) {
    const f = await questionFixture();
    const s = subject(f);
    if (group) {
      placeGroupSource(f.core, {
        channelId: 'dm-ada',
        fingerprint,
        conversationId: 'oc_team',
        messageId: 'om_team_ask',
      });
      s.target.conversationId = 'oc_team';
    }
    const pending = await f.start();
    s.target.messageId = pending.delivery.receipt?.messageId ?? `om_${pending.delivery.id}`;
    const observe = async (result: unknown) => ({
      result,
      answer: await outcome(pending.answer),
      pending: f.owner.pending('ada', pending.delivery.id) !== undefined,
      resolutions: f.core.channels.readMessages('dm-ada').flatMap((message) =>
        message.userQuestionResolution
          ? [
              {
                state: message.userQuestionResolution.state,
                answers: message.userQuestionResolution.answers,
                actor: message.userQuestionResolution.actor?.actorId,
              },
            ]
          : [],
      ),
    });
    const act = () =>
      f.core.externalMessaging.questions.action(
        s.providerId,
        {
          version: 1,
          channel: 'feishu',
          botId: s.target.botId,
          fingerprint: s.fingerprint,
          actorId: s.target.actorId,
          conversationId: s.target.conversationId,
          messageId: s.target.messageId,
          requestId: pending.delivery.id,
          action: 'answer',
          values: [{ selected: [1] }],
        },
        s.abort.signal,
      );
    const text = (body: string) => () =>
      f.core.externalMessaging.questions.text(s.providerId, inbound(s, body), s.abort.signal);
    return { f, s, pending, observe, act, text };
  }

  for (const group of [false, true]) {
    const where = group ? 'group' : 'DM';
    it.each(rows)(`${where} card: $name`, async ({ arrange }) => {
      const c = await questionCase(group);
      await arrange?.(c.s);
      expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
    });
    it.each(rows)(`${where} text: $name`, async ({ arrange }) => {
      const c = await questionCase(group);
      await arrange?.(c.s);
      expect(await c.observe(await attempt(c.text('B'), c.s))).toMatchSnapshot();
    });
  }

  it('a bare DM answer needs the only authorized question', async () => {
    const c = await questionCase(false);
    c.s.target.actorId = 'ou_mallory';
    const event = inbound(c.s, 'B');
    delete event.reply.parentId;
    const result = await c.f.core.externalMessaging.questions.text(
      c.s.providerId,
      event,
      c.s.abort.signal,
    );
    expect(await c.observe(result)).toMatchSnapshot();
  });

  it('a replayed answer is recorded once', async () => {
    const c = await questionCase(false);
    const first = await attempt(c.act, c.s);
    const second = await attempt(c.act, c.s);
    expect(await c.observe([first, second])).toMatchSnapshot();
  });

  it('an answer from the owner settles the question once', async () => {
    const c = await questionCase(false);
    await c.f.owner.answer(
      'ada',
      c.pending.delivery.id,
      { answers: [{ id: 'choice', selected: ['main'] }] },
      OWNER_HUMAN_CONTEXT,
    );
    expect(await c.observe(await attempt(c.act, c.s))).toMatchSnapshot();
  });
});
