import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createBridgeMethodsForHumans } from '../src/bridge/methods.js';
import { writeZip } from '../src/bots/zip-archive.js';
import { dmChannelId } from '../src/channels/channel.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { defineSchemaPlan } from '../src/database/schema.js';
import { humanContext, OWNER_HUMAN_CONTEXT as owner } from '../src/humans/context.js';
import { MEMBER_METHODS } from '../src/team/member-methods.js';
import { createCore } from '../src/plugin.js';
import type { OrchestratorAgentRun } from '../src/runtime/bot-runtime.js';
import { orchestratorPromptSections } from './fixtures/orchestrator-prompt.js';
import { managerShellAuthority } from '../src/features/tob/cli-runtime.js';
import { TobError } from '../src/tob/service.js';
import { alwaysAsksHuman } from '../src/features/tob/cli-approval.js';
import { createTempRoot } from './helpers.js';
import { fixture, bob } from './team-member-lifecycle-fixtures.js';

const both = ['manage-app', 'manage-bots'];

const routineRows = (port: ReturnType<typeof attachOperationalModule>) =>
  port.read((db) =>
    db
      .prepare(
        `SELECT bot_slug AS botSlug, owner_human_id AS ownerHumanId,
          capabilities_json AS capabilities, source, notice_pending AS noticePending
         FROM bot_routine_management_approvals ORDER BY bot_slug`,
      )
      .all(),
  );

it('keeps every Auto approval selection and grants the entry only within the grants already held', () => {
  const dshHome = createTempRoot('routine-management-');
  const old = mountOperationalDatabase({
    dshHome,
    schemaPlan: defineSchemaPlan(
      BOT_HARNESS_SCHEMA_PLAN.migrations.slice(
        0,
        BOT_HARNESS_SCHEMA_PLAN.migrations.findIndex(
          (migration) => migration.id === 'routine-management-approval',
        ),
      ),
    ),
  });
  const bodies: Record<string, string> = {
    global: JSON.stringify({ displayName: 'Global', approvalTemplate: '@global' }),
    narrow: JSON.stringify({ displayName: 'Narrow', approvalTemplate: 'cautious' }),
    off: JSON.stringify({ displayName: 'Off' }),
    ordinary: JSON.stringify({ displayName: 'Ordinary', approvalTemplate: '@global' }),
    archived: JSON.stringify({ displayName: 'Archived', paused: true }),
    member: JSON.stringify({ displayName: 'Member', approvalTemplate: '@global' }),
  };
  const grants: [string, string][] = [
    ['global', 'manage-app'],
    ['global', 'manage-bots'],
    ['narrow', 'manage-app'],
    ['off', 'manage-bots'],
    ['archived', 'manage-app'],
    ['member', 'manage-app'],
  ];
  attachOperationalModule(old, 'grant-fixture').transaction((db) => {
    db.prepare(
      "INSERT INTO humans (human_id, display_name, status, created_at) VALUES ('bob', 'Bob', 'active', '2026-01-01T00:00:00.000Z')",
    ).run();
    const bot = db.prepare(
      'INSERT INTO persona_bots (slug, body, owner_human_id) VALUES (?, ?, ?)',
    );
    for (const [slug, body] of Object.entries(bodies))
      bot.run(slug, body, slug === 'member' ? 'bob' : owner.humanId);
    const grant = db.prepare(
      "INSERT INTO bot_management_grants VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
    );
    for (const [slug, capability] of grants) grant.run(slug, capability);
  });
  old.close();
  const upgraded = mountOperationalDatabase({ dshHome, schemaPlan: BOT_HARNESS_SCHEMA_PLAN });
  const port = attachOperationalModule(upgraded, 'grant-fixture');
  try {
    for (const [slug, body] of Object.entries(bodies))
      expect(
        port.read(
          (db) => db.prepare('SELECT body FROM persona_bots WHERE slug = ?').get(slug)?.['body'],
        ),
      ).toBe(body);
    expect(routineRows(port)).toEqual([
      {
        botSlug: 'global',
        ownerHumanId: owner.humanId,
        capabilities: JSON.stringify(both),
        source: 'upgrade',
        noticePending: 1,
      },
      {
        botSlug: 'narrow',
        ownerHumanId: owner.humanId,
        capabilities: '["manage-app"]',
        source: 'upgrade',
        noticePending: 1,
      },
      {
        botSlug: 'off',
        ownerHumanId: owner.humanId,
        capabilities: '["manage-bots"]',
        source: 'upgrade',
        noticePending: 1,
      },
    ]);
    port.transaction((db) =>
      db.prepare("DELETE FROM bot_routine_management_approvals WHERE bot_slug = 'off'").run(),
    );
  } finally {
    upgraded.close();
  }
  const restarted = mountOperationalDatabase({ dshHome, schemaPlan: BOT_HARNESS_SCHEMA_PLAN });
  try {
    expect(
      (
        routineRows(attachOperationalModule(restarted, 'grant-fixture')) as { botSlug: string }[]
      ).map((row) => row.botSlug),
    ).toEqual(['global', 'narrow']);
  } finally {
    restarted.close();
  }
});

it('posts one upgrade notice to the Bot’s own DM and never repeats it', () => {
  const { core } = fixture();
  core.registry.create({ slug: 'manager', displayName: 'Manager' });
  core.tob.setManagementGrant(owner, 'manager', 'manage-app', true);
  attachOperationalModule(core.operationalDatabase, 'routine-fixture').transaction((db) => {
    db.prepare(`
      INSERT INTO bot_routine_management_approvals
        (bot_slug, owner_human_id, capabilities_json, source, enabled_at, notice_pending)
      VALUES ('manager', ?, '["manage-app"]', 'upgrade', '2026-12-06T00:00:00.000Z', 1)
    `).run(owner.humanId);
  });
  const notices = () =>
    core.channels
      .readMessages(dmChannelId('manager'))
      .filter((message) => message.managementApprovalNotice);
  core.tob.publishManagementApprovalUpgradeNotices();
  core.tob.publishManagementApprovalUpgradeNotices();
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toMatchObject({ author: { kind: 'system' } });
  expect(core.registry.get('manager')?.approvalTemplate).not.toBe('@management-cli');
  expect(core.tob.routineManagementApproval('manager')).toMatchObject({
    capabilities: ['manage-app'],
    source: 'upgrade',
  });
});

it('gives a new Bot no entry and lets only its Human turn it on within live grants and off', () => {
  const { core } = fixture();
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', true);
  expect(core.tob.routineManagementApproval('ada')).toBeUndefined();
  expect(() =>
    core.tob.setRoutineManagementApproval({ ...owner, caller: 'bot' }, 'ada', true),
  ).toThrow(expect.objectContaining({ code: 'permission-required' }));
  expect(() => core.tob.setRoutineManagementApproval(bob, 'ada', true)).toThrow(TobError);
  expect(core.tob.setRoutineManagementApproval(owner, 'ada', true)).toMatchObject({
    ownerHumanId: owner.humanId,
    capabilities: ['manage-app'],
    source: 'owner',
  });
  core.tob.setManagementGrant(owner, 'ada', 'manage-bots', true);
  expect(core.tob.setRoutineManagementApproval(owner, 'ada', true)?.capabilities).toEqual([
    'manage-app',
  ]);
  expect(core.tob.setRoutineManagementApproval(owner, 'ada', false)).toBeUndefined();
  expect(core.tob.setRoutineManagementApproval(owner, 'ada', true)?.capabilities).toEqual(both);
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', false);
  expect(core.tob.routineManagementApproval('ada')).toBeDefined();
  core.tob.setManagementGrant(owner, 'ada', 'manage-bots', false);
  expect(core.tob.routineManagementApproval('ada')).toBeUndefined();
  expect(() => core.tob.setRoutineManagementApproval(owner, 'ada', true)).toThrow(
    expect.objectContaining({ code: 'management-grant-required' }),
  );
});

it('gives a new built-in Tob both grants and lets only an authorized Human change them', async () => {
  const { core } = fixture();
  const home = await core.tob.ensure();
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  const methods = createBridgeMethodsForHumans(core);
  const on = { slug: 'ada', capability: 'manage-app', enabled: true, confirm: true };
  const denial = { ok: false, error: { code: 'permission-required' } };
  expect(MEMBER_METHODS.has('managementGrants')).toBe(true);
  expect(methods(bob).managementGrants({})).toEqual({
    ok: true,
    value: { tobSlug: home.botSlug, holders: [], editable: false, memberBot: true },
  });
  expect(methods(owner).managementGrants({})).toEqual({
    ok: true,
    value: {
      tobSlug: home.botSlug,
      holders: [{ botSlug: home.botSlug, capabilities: both }],
      editable: true,
      memberBot: false,
    },
  });
  expect(methods(bob).managementGrantSet(on)).toMatchObject({
    ok: false,
    error: { code: 'bot-not-found' },
  });
  expect(methods({ ...owner, caller: 'bot' }).managementGrantSet(on)).toMatchObject(denial);
  expect(methods(owner).managementGrantSet({ ...on, confirm: false })).toMatchObject({
    ok: false,
    error: { code: 'invalid-input' },
  });
  expect(methods(owner).managementGrantSet(on)).toMatchObject({
    ok: true,
    value: { botSlug: 'ada', capabilities: ['manage-app'], changed: true, noAppManager: false },
  });
  expect(core.tob.managementGrantHolders()).toEqual(
    [
      { botSlug: 'ada', capabilities: ['manage-app'] },
      { botSlug: home.botSlug, capabilities: both },
    ].sort((a, b) => a.botSlug.localeCompare(b.botSlug)),
  );
});

it('writes one timeline marker per change into the Bot’s own Human DM only', async () => {
  const { core } = fixture();
  const home = await core.tob.ensure();
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', true);
  expect(core.tob.setManagementGrant(owner, 'ada', 'manage-app', true)).toMatchObject({
    changed: false,
  });
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', false);
  expect(
    core.channels.readMessages(dmChannelId('ada')).map((message) => message.managementGrant),
  ).toEqual([
    { botSlug: 'ada', botName: 'Ada', capability: 'manage-app', enabled: false },
    { botSlug: 'ada', botName: 'Ada', capability: 'manage-app', enabled: true },
  ]);
  expect(core.channels.readMessages(home.channelId)).toEqual([]);
});

it('lets the built-in Tob be archived, refuses deletion and warns about the last App manager', async () => {
  const { core } = fixture();
  const home = await core.tob.ensure();
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  const bridge = createBridgeMethodsForHumans(core)(owner);
  expect(core.deletions.preview(home.botSlug)).toMatchObject({ lastAppManager: true });
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', true);
  expect(core.deletions.preview(home.botSlug).lastAppManager).toBeUndefined();
  expect(bridge.pause({ slug: home.botSlug })).toMatchObject({ ok: true });
  expect(core.deletions.preview('ada')).toMatchObject({ lastAppManager: true });
  expect(core.tob.setManagementGrant(owner, 'ada', 'manage-app', false)).toMatchObject({
    noAppManager: true,
  });
  const preview = core.deletions.preview(home.botSlug);
  await expect(core.deletions.confirm(home.botSlug, preview.token, false)).rejects.toMatchObject({
    code: 'protected-bot',
  });
  expect(core.registry.get(home.botSlug)?.paused).toBe(true);
  expect(core.tob.managementGrantHolders()).toEqual([]);
  await expect(core.tob.ensure()).rejects.toThrow('tob-identity-unavailable');
});

it('revokes every grant on an Owner transfer and grants both to the incoming Owner’s Tob', async () => {
  const { core } = fixture();
  const previous = await core.tob.ensure(owner);
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  core.tob.setManagementGrant(owner, 'ada', 'manage-app', true);
  core.tob.setRoutineManagementApproval(owner, 'ada', true);
  await core.team.setOwnerPassword(owner, 'owner-password-1');
  const member = await core.team.createMember(owner, 'next-owner', 'Next');
  const next = humanContext(member.member.humanId);
  await core.team.changePassword(next, member.initialPassword, 'next-password-1', false);
  await core.team.transferOwner(owner, next.humanId, 'owner-password-1');
  await core.tob.onOwnerChanged();
  const target = await core.tob.ensure(next);
  expect(core.registry.get(previous.botSlug)?.protection).toBeUndefined();
  expect(core.registry.get(target.botSlug)?.protection?.deletion).toBe('deny');
  expect(core.tob.managementGrantHolders()).toEqual([
    { botSlug: target.botSlug, capabilities: both },
  ]);
  expect(core.tob.routineManagementApproval('ada')).toBeUndefined();
});

it('migrates a Profile with an existing built-in Tob to both grants', () => {
  const home = createTempRoot('management-grant-migration-');
  const old = mountOperationalDatabase({
    dshHome: home,
    schemaPlan: defineSchemaPlan(
      BOT_HARNESS_SCHEMA_PLAN.migrations.slice(
        0,
        BOT_HARNESS_SCHEMA_PLAN.migrations.findIndex(
          (migration) => migration.id === 'bot-management-grants',
        ),
      ),
    ),
  });
  attachOperationalModule(old, 'grant-fixture').transaction((db) => {
    db.prepare(
      "INSERT INTO persona_bots (slug, body, owner_human_id) VALUES ('tob', '{}', 'local-human')",
    ).run();
    db.prepare("INSERT INTO tob_identity (human_id, bot_slug) VALUES ('local-human', 'tob')").run();
  });
  old.close();
  const upgraded = mountOperationalDatabase({ dshHome: home, schemaPlan: BOT_HARNESS_SCHEMA_PLAN });
  try {
    expect(
      attachOperationalModule(upgraded, 'grant-fixture').read((db) =>
        db
          .prepare(
            "SELECT json_extract(body, '$.protection') AS protection FROM persona_bots WHERE slug = 'tob'",
          )
          .get(),
      ),
    ).toMatchObject({
      protection: JSON.stringify({
        deletion: 'deny',
        presentation: 'retain-customizations',
        lifetime: 'owner-tenure',
      }),
    });
    expect(
      attachOperationalModule(upgraded, 'grant-fixture').read((db) =>
        db
          .prepare('SELECT bot_slug, capability FROM bot_management_grants ORDER BY capability')
          .all(),
      ),
    ).toEqual([
      { bot_slug: 'tob', capability: 'manage-app' },
      { bot_slug: 'tob', capability: 'manage-bots' },
    ]);
  } finally {
    upgraded.close();
  }
});

it('imports a Bot without any management grant', async () => {
  const { core } = fixture();
  const home = await core.tob.ensure();
  const bridge = createBridgeMethodsForHumans(core)(owner);
  const bytes = writeZip([
    { path: 'SOUL.md', data: Buffer.from('I manage another Environment.') },
    {
      path: '.botharness/bot.json',
      data: Buffer.from(JSON.stringify({ name: 'Imported', managementGrants: both })),
    },
  ]);
  const input = {
    uploadKey: 'grant-import-upload',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
  };
  expect(bridge.zipUploadBegin(input).ok).toBe(true);
  expect(
    bridge.zipUploadChunk({ ...input, offset: 0, dataBase64: bytes.toString('base64') }).ok,
  ).toBe(true);
  expect(
    await bridge.zipImport({ ...input, operationKey: 'grant-import-op', displayName: 'Imported' }),
  ).toMatchObject({ ok: true });
  expect(core.tob.managementGrantHolders().map((holder) => holder.botSlug)).toEqual([home.botSlug]);
});

it('tells the Bot about a toggle once, in its next Human DM turn, and expires a captured broker', async () => {
  const handled: OrchestratorAgentRun[] = [];
  let core: ReturnType<typeof createCore>;
  let revokeObserved = false;
  core = createCore({
    dshHome: createTempRoot('management-grant-sessions-'),
    agents: {
      async runOrchestrator(run) {
        handled.push(run);
        if (run.message.includes('Revoke now')) {
          const authority = core.runtime.captureTobCliAuthority!(run.sessionId);
          core.tob.setManagementGrant(owner, run.bot.slug, 'manage-app', false);
          core.tob.setManagementGrant(owner, run.bot.slug, 'manage-bots', false);
          expect(authority).toThrow('tob-authority-required');
          revokeObserved = true;
        }
      },
      async runAssignment() {},
      requestAssignment() {
        throw new Error('unexpected Assignment');
      },
      async close() {},
    },
  });
  try {
    const home = await core.tob.ensure();
    core.registry.create({ slug: 'ada', displayName: 'Ada' });
    const adaDm = core.channels.getOrCreateDm(owner, 'ada', 'Ada')!;
    const group = core.channels.createGroup(owner, { name: 'Ada Group', members: ['ada'] });
    const bridge = createBridgeMethodsForHumans(core)(owner);
    const send = async (channelId: string, body: string, mentions?: object[]) => {
      expect(
        (
          await bridge.channelSend({
            channelId,
            messageId: 'human-' + randomUUID(),
            body,
            mentions,
          })
        ).ok,
      ).toBe(true);
      await core.runtime.whenIdle();
    };
    await send(home.channelId, 'Revoke now');
    expect(revokeObserved).toBe(true);
    await send(adaDm.id, 'First DM');
    const before = handled.at(-1)!;
    expect(before.holdsManagementGrant?.()).toBe(false);
    core.tob.setManagementGrant(owner, 'ada', 'manage-app', true);
    await send(adaDm.id, 'Second DM');
    expect(handled.at(-1)).toMatchObject({ sessionId: before.sessionId, resume: true });
    expect(handled.at(-1)?.holdsManagementGrant?.()).toBe(true);
    expect(handled.at(-1)?.message).toContain('turned on "Manage the App" for you');
    await send(adaDm.id, 'Third DM');
    expect(handled.at(-1)?.message).not.toContain('[Host timeline]');
    await send(group.id, '@Ada Check the Group', [
      { start: 0, end: 4, botSlug: 'ada', label: 'Ada' },
    ]);
    expect(handled.at(-1)?.inboundChannelId).toBe(group.id);
    expect(handled.at(-1)?.message).not.toContain('[Host timeline]');
    expect(core.channels.get(group.id)?.members).toEqual(['ada']);
  } finally {
    core.schedules.close();
    core.externalMessaging.close();
    await core.runtime.close();
    await core.tob.close();
    core.operationalDatabase.close();
  }
});

it('refuses CLI commands when the turn has no Human DM authority', () => {
  const authority = managerShellAuthority(() => {
    throw new TobError('human-dm-required');
  });
  expect(() => authority()).toThrow('human-dm-required');
  expect(() => authority.beginWrite()).toThrow('human-dm-required');
  expect(() => authority.sources).toThrow('human-dm-required');
  const missing = managerShellAuthority(() => undefined);
  expect(() => missing()).toThrow('tob-authority-required');
});

it('adds the one manager line only for a grant holder and keeps the Group tools text for everyone', () => {
  const text = () => '';
  const manager = orchestratorPromptSections(text, true).role;
  const ordinary = orchestratorPromptSections(text, false).role;
  expect(manager).toContain('run deepseekbot capabilities and doctor first');
  expect(ordinary).not.toContain('deepseekbot capabilities');
  for (const role of [manager, ordinary]) {
    expect(role).toContain('group_create');
    expect(role).not.toContain('bot_create');
    expect(role).not.toContain('delegate once');
  }
});

it('always asks the Human for deletion, other Bots’ Memory, backup restore, credentials and pairing', () => {
  for (const command of [
    'bot-delete-confirm',
    'pause',
    'memory-save',
    'memory-restore-commit',
    'profile-backup-restore',
    'secret-put',
    'connector-key-set',
    'connector-grant',
    'connector-remove',
    'device-pair',
    'pairing-review',
  ])
    expect(alwaysAsksHuman(command)).toBe(true);
  for (const command of [
    'model-default',
    'settings-set',
    'create',
    'group-create',
    'doctor',
    'connectors',
  ])
    expect(alwaysAsksHuman(command)).toBe(false);
});
