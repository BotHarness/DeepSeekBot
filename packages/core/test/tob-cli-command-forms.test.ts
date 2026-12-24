import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ALWAYS_ASK_CLI_COMMANDS,
  approveTobCliOperation,
} from '../src/features/tob/cli-approval.js';
import { startTobCliBroker, type TobCliWriteProposal } from '../src/features/tob/cli-broker.js';
import {
  classifyTobHostCli,
  createTobHostCliOperations,
} from '../src/features/tob/cli-host-commands.js';
import { cliEffects, hasCliDeclaration } from '../src/kernel/cli-effects.js';
import { CLI_FAMILIES, resolvedCliCommand } from '../src/kernel/cli-invocation.js';
import type { ToolAutoApproval } from '../src/workspaces/tool-approval.js';
import type { ToolApprovalRuleStore } from '../src/workspaces/tool-approval-rules.js';
import { fixture, writeAfterApproval } from './fixtures/tob-cli-approval.js';

describe('a management command is recognised however it is written', () => {
  const forms = Object.entries(CLI_FAMILIES).flatMap(([family, { commands }]) =>
    Object.entries(commands).map(([action, command]) => ({
      command,
      argv: [...family.split(' '), action, 'ada'],
    })),
  );
  const alwaysAsk = [
    ...[...ALWAYS_ASK_CLI_COMMANDS].map((command) => ({ command, argv: [command, 'ada'] })),
    ...forms.filter(({ command }) => ALWAYS_ASK_CLI_COMMANDS.has(command)),
    { command: 'release-channel-set', argv: ['release-channel-set', 'nightly', '--confirm'] },
    { command: 'release-channel-set', argv: ['release-channel-set', 'stable'] },
  ].map((form) => ({ ...form, written: form.argv.join(' ') }));
  const operation = (argv: string[]): TobCliWriteProposal => ({
    command: argv[0]!,
    target: argv[0]!,
    via: 'cli',
    previousValue: null,
    patch: { argv },
  });
  const askingTemplate = (): ToolAutoApproval => ({
    template: () => ({ name: 'cautious', text: 'Cautious' }),
    review: async () => ({ outcome: 'ask-human', reason: 'Ask' }),
    log: vi.fn(),
  });
  const modes = {
    'Full Access': () => {
      const f = fixture({ autoApproval: askingTemplate() });
      f.setFullAccess(true);
      return f;
    },
    'reviewer approval': () =>
      fixture({
        autoApproval: {
          template: () => ({ name: 'routine', text: 'Allow' }),
          review: async () => ({ outcome: 'allow', reason: 'Allowed' }),
          log: vi.fn(),
        },
      }),
    'a saved rule': () =>
      fixture({
        rules: {
          match: ({ explicitOnly }: { explicitOnly?: boolean }) =>
            explicitOnly ? undefined : { id: 'rule', kind: 'tool', botSlug: 'tob' },
          matchPrefix: () => undefined,
          recordAutoApproval: vi.fn(),
        } as unknown as ToolApprovalRuleStore,
      }),
    'the routine management entry': () => {
      const f = fixture({ autoApproval: askingTemplate() });
      return { ...f, options: { ...f.options, routineManagementCovered: () => true } };
    },
  };

  it('resolves every family form to a declared command', () => {
    for (const { command, argv } of forms) {
      expect(hasCliDeclaration(command), command).toBe(true);
      expect(resolvedCliCommand(argv), argv.join(' ')).toBe(command);
    }
  });

  it('leaves no split form of an always-ask command unrecognised', () => {
    for (const command of ALWAYS_ASK_CLI_COMMANDS)
      for (let at = command.indexOf('-'); at > 0; at = command.indexOf('-', at + 1)) {
        const argv = [command.slice(0, at), command.slice(at + 1), 'ada'];
        const resolved = resolvedCliCommand(argv);
        if (resolved === undefined || ALWAYS_ASK_CLI_COMMANDS.has(resolved)) continue;
        if (resolved === 'private') {
          expect(() => classifyTobHostCli(argv)).toThrow('cli-command-refused');
          continue;
        }
        const effects = cliEffects(argv);
        expect(
          effects?.authority === 'management' || effects?.changes === 'none',
          argv.join(' '),
        ).toBe(true);
      }
  });

  it('does not resolve an unknown command, action or option', () => {
    for (const argv of [
      ['unknown'],
      ['bots', 'erase', 'ada'],
      ['bots', 'constructor', 'ada'],
      ['skills'],
      ['bots', 'delete', '--no-such-option'],
    ])
      expect(resolvedCliCommand(argv), argv.join(' ')).toBeUndefined();
  });

  describe.each(Object.entries(modes))('with %s', (mode, open) => {
    it.each(alwaysAsk)('asks before $written', async ({ argv }) => {
      const f = open();
      const pending = writeAfterApproval({ ...f.options, operation: operation(argv) });
      const card = await f.card();
      expect(pending.write).not.toHaveBeenCalled();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('asks before a command it cannot resolve', async () => {
      const f = open();
      const pending = writeAfterApproval({
        ...f.options,
        operation: operation(['bots', 'erase', 'ada']),
      });
      const card = await f.card();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false });
      expect(pending.write).not.toHaveBeenCalled();
    });

    it('still runs a routine command without a card', async () => {
      const f = open();
      const pending = writeAfterApproval({
        ...f.options,
        operation: operation(['schedule-delete', 'daily', '--expected-revision', '3']),
        ...(mode === 'Full Access' && { routineManagementCovered: () => true }),
      });
      expect(await pending.result).toMatchObject({ ok: true });
      expect(f.messages.filter((message) => message.toolApprovalRequest)).toEqual([]);
    });

    it('asks through the command endpoint for each family form', async () => {
      for (const { command, argv } of forms.filter(({ command }) =>
        ALWAYS_ASK_CLI_COMMANDS.has(command),
      )) {
        if (command === 'host-revoke-browser-sessions') continue;
        const f = open();
        const run = vi.fn(async () => ({ exitCode: 0, stdout: '{}' }));
        const broker = await startTobCliBroker({
          signal: f.controller.signal,
          authorize: () => {},
          approve: (proposal, signal) =>
            approveTobCliOperation({ ...f.options, operation: proposal, signal }),
          readSetting: () => ({ scope: 'global', value: 1, revision: 1 }),
          writeSetting: async () => ({ scope: 'global', value: 1, revision: 1 }),
          prepareOperation: createTobHostCliOperations({ run }),
          capabilities: [],
        });
        try {
          const response = fetch(broker.endpoint + '/invoke', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + broker.token,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ command: 'cli', args: { argv } }),
          });
          const card = await f.card();
          expect(run).not.toHaveBeenCalled();
          await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
          expect(await (await response).json()).toMatchObject({
            ok: false,
            error: { code: 'approval-denied' },
          });
          expect(run).not.toHaveBeenCalled();
        } finally {
          await broker.close();
        }
      }
    });
  });
});
