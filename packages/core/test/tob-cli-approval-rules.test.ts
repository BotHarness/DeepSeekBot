import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval';
import type { ChannelMessage, ChannelRecord } from '../src/channels/channel.js';
import type { ChannelStore } from '../src/channels/store.js';
import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { approveTobCliOperation } from '../src/features/tob/cli-approval.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { CLI_EFFECTS, cliEffects } from '../src/kernel/cli-effects.js';
import { CLI_ACTION_WORDS, resolvedCliAction } from '../src/kernel/cli-invocation.js';
import type { SessionOwnership } from '../src/sessions/ownership.js';
import { ChannelToolApproval } from '../src/workspaces/tool-approval.js';
import { createToolApprovalRuleStore } from '../src/workspaces/tool-approval-rules.js';
import { createTempRoot, recordAppend } from './helpers.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((close) => close());
});

function fixture() {
  const database = mountOperationalDatabase({
    dshHome: createTempRoot('bh-cli-rules-'),
    schemaPlan: BOT_HARNESS_SCHEMA_PLAN,
  });
  const rules = createToolApprovalRuleStore(
    attachOperationalModule(database, 'tool-approval-rules'),
  );
  const messages: ChannelMessage[] = [];
  const channel = { id: 'dm-tob', type: 'dm', botSlug: 'tob' } as ChannelRecord;
  const channels = {
    get: (id: string) => (id === channel.id ? channel : undefined),
    message: (_id: string, id: string) => messages.find((message) => message.id === id),
    appendMessage: recordAppend(messages),
  } as unknown as ChannelStore;
  const owner = { sessionId: 'tob-root', botSlug: 'tob', rootRole: 'orchestrator' as const };
  const approvals = new ChannelToolApproval(
    channels,
    { resolve: () => owner } as unknown as SessionOwnership,
    rules,
    () => 'folder',
  );
  cleanups.push(() => {
    approvals.close();
    database.close();
  });
  const agent = {
    session: { id: owner.sessionId, header: { cwd: '/test/tob' }, snapshotEvents: () => [] },
  } as unknown as Agent;
  const signal = new AbortController().signal;
  const cards = () => messages.filter((message) => message.toolApprovalRequest);
  let calls = 0;

  async function run(written: string, answer: 'allowed-always-tool' | 'rejected' = 'rejected') {
    const argv = written.split(' ');
    const before = cards().length;
    const result = approveTobCliOperation({
      execution: {
        agent,
        name: 'shell',
        callId: ToolCallId(`shell-${++calls}`),
        arguments: { command: written },
        token: Symbol('shell'),
        signal,
      } as ToolExecution,
      operation: {
        command: argv[0]!,
        target: argv[0]!,
        via: 'cli',
        previousValue: null,
        patch: { argv },
      },
      signal,
      authorize: () => {},
      approval: {
        request: async (input: Parameters<ApprovalService['request']>[0]) =>
          (await approvals.ask(input)) ?? 'unavailable',
      } as unknown as ApprovalService,
      channelApproval: approvals,
      fullAccess: () => false,
    }).then(
      () => true,
      () => false,
    );
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(settled || cards().length > before).toBe(true));
    const card = cards()[before];
    if (card) await approvals.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, answer);
    return { ran: await result, card: card?.toolApprovalRequest };
  }

  function saveOld(toolName: string, explicit = true) {
    const rule = rules.createPending({
      botSlug: 'tob',
      role: 'orchestrator',
      scopeKey: explicit ? JSON.stringify(['folder', 'explicit-approval']) : 'folder',
      kind: 'tool',
      toolName,
      input: '',
    });
    rules.activate('tob', rule.id);
    return rule;
  }
  return { run, rules, saveOld };
}

describe('Always allow on a management command card', () => {
  it.each([
    ['bots delete ada', 'bot-delete-confirm', 'bot-delete-confirm bob', 'bots visibility-set ada'],
    ['skills add one', 'skills-add', 'skills add two', 'skills update one'],
    ['connector grant one', 'connector-grant', 'connector-grant two', 'connector revoke one'],
    ['roles create one', 'roles create', 'roles create two', 'roles delete one'],
    ['spaces create one', 'spaces create', 'spaces create two', 'spaces delete one'],
    ['members invite one', 'members invite', 'members invite two', 'members transfer one'],
    [
      'release-channel-set nightly --confirm',
      'release-channel-set',
      'release-channel-set stable',
      'release-install 1.9.0 --confirm',
    ],
    ['device-lan disable', 'device-lan disable', 'device-lan disable', 'device-lan enable'],
    [
      'connection-host one sign-out',
      'connection-host sign-out',
      'connection-host two sign-out',
      'connection-host one revoke-device',
    ],
    [
      'team-mode owner-sign-in enable',
      'team-mode owner-sign-in enable',
      'team-mode owner-sign-in enable',
      'team-mode owner-sign-in disable',
    ],
  ])('after %s covers only %s', async (first, action, same, other) => {
    const f = fixture();
    const saved = await f.run(first, 'allowed-always-tool');
    expect(saved).toMatchObject({
      ran: true,
      card: { toolName: `deepseekbot ${action}`, allowAlways: true },
    });
    expect(f.rules.list('tob')).toMatchObject([
      { kind: 'tool', toolName: `deepseekbot ${action}` },
    ]);
    expect(await f.run(same)).toEqual({ ran: true, card: undefined });
    const asked = await f.run(other);
    expect(asked.ran).toBe(false);
    expect(asked.card).toBeDefined();
    f.rules.revoke('tob', f.rules.list('tob')[0]!.id);
    expect((await f.run(same)).card).toBeDefined();
  });

  it.each([
    ['deepseekbot bots', 'bots delete ada'],
    ['deepseekbot skills', 'skills add one'],
    ['deepseekbot connector', 'connector grant one'],
    ['deepseekbot roles', 'roles delete one'],
    ['deepseekbot bot-mode-set', 'bot-mode-set ada'],
  ])('shows a normal card for an older %s rule and keeps it revocable', async (name, written) => {
    const f = fixture();
    const old = f.saveOld(name);
    const asked = await f.run(written);
    expect(asked).toMatchObject({ ran: false, card: { allowAlways: true } });
    expect(f.rules.list('tob')).toMatchObject([{ id: old.id, toolName: name }]);
    expect(f.rules.list('tob')[0]!.revokedAt).toBeUndefined();
    expect(f.rules.revoke('tob', old.id)?.revokedAt).toBeDefined();
  });

  it('keeps an older rule that already named one action', async () => {
    const f = fixture();
    f.saveOld('deepseekbot bot-delete-confirm');
    expect(await f.run('bot-delete-confirm ada')).toEqual({ ran: true, card: undefined });
  });

  it('leaves the rule of an ordinary command as it was', async () => {
    const f = fixture();
    f.saveOld('deepseekbot schedule-delete', false);
    expect(await f.run('schedule-delete daily --expected-revision 3')).toEqual({
      ran: true,
      card: undefined,
    });
  });

  it.each(['bots erase ada', 'roles', 'roles Delete', 'roles delete!now', 'connection-host one'])(
    'does not offer Always allow for %s, whose action is unclear',
    async (written) => {
      const f = fixture();
      const asked = await f.run(written);
      expect(asked.ran).toBe(false);
      expect(asked.card).toMatchObject({ externalDecision: 'each-use', allowAlways: false });
    },
  );
});

describe('action words of management commands', () => {
  const source = readFileSync(new URL('../src/kernel/cli-effects.ts', import.meta.url), 'utf8');
  const quoted = (text: string) =>
    [...text.matchAll(/'([a-z][a-z-]*)'/gu)].map(([, word]) => word!);
  const effectsSource = source.slice(
    source.indexOf('function botAccessEffects('),
    source.indexOf('export function cliEffects('),
  );
  const cases = effectsSource
    .slice(effectsSource.indexOf('switch (command)'))
    .split(/\n    (?=case ')/u)
    .slice(1);

  it('names every command whose effects depend on its action word', () => {
    const words = [...new Set([...quoted(effectsSource), 'unlisted'])];
    const commands = cases.map((text) => quoted(text)[0]!).filter((name) => name in CLI_EFFECTS);
    expect(commands.length).toBeGreaterThan(30);
    const missing = commands.filter((command) => {
      const seen = words.map((word) => cliEffects([command, word]));
      return (
        new Set(seen.map((effects) => JSON.stringify(effects))).size > 1 &&
        seen.some((effects) => effects?.authority === 'management') &&
        words.some(
          (word) =>
            cliEffects([command, word])?.authority === 'management' &&
            resolvedCliAction([command, word]) === command,
        )
      );
    });
    expect(missing).toEqual([]);
  });

  it('knows every command whose action is its second word', () => {
    const second = cases.filter((text) => text.includes('rest[1]')).map((text) => quoted(text)[0]);
    expect(second).toEqual(['market', 'team-mode', 'connection-host']);
  });

  it('lists only declared commands', () => {
    for (const command of Object.keys(CLI_ACTION_WORDS))
      expect(Object.hasOwn(CLI_EFFECTS, command), command).toBe(true);
  });
});
