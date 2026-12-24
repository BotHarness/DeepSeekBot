import { canonicalCliCommandName } from './cli-command-names.js';
import { hasCliDeclaration } from './cli-effects.js';
import { parseBotCliArgs } from './cli-options.js';

const prefixed = (family: string, actions: readonly string[]): Record<string, string> =>
  Object.fromEntries(actions.map((action) => [action, `${family}-${action}`]));

interface CliFamily {
  commands: Readonly<Record<string, string>>;
  kept?: Readonly<Record<string, string>>;
  usage: string;
  help: boolean;
}

export const CLI_FAMILIES: Readonly<Record<string, CliFamily>> = {
  bots: {
    commands: { list: 'list', show: 'show', create: 'create', delete: 'bot-delete-confirm' },
    kept: Object.fromEntries(
      [
        'visibility',
        'visibility-set',
        'switches',
        'reachable',
        'proactive-opt-out',
        'access-directory',
        'access-roles',
        'channels',
      ].map((action) => [action, 'bot-access']),
    ),
    usage: 'invalid-input',
    help: false,
  },
  'market skills': {
    commands: {
      sections: 'market-skills-sections',
      search: 'market-skills-search',
      show: 'marketplace-skill-detail',
    },
    usage: 'market takes skills search, show or sections.',
    help: true,
  },
  skills: {
    commands: prefixed('skills', [
      'publish',
      'replace',
      'delete',
      'mine',
      'added',
      'add',
      'diff',
      'update',
    ]),
    usage: 'skills takes add, added, diff, update, publish, replace, delete or mine.',
    help: true,
  },
  connector: {
    commands: {
      list: 'connectors',
      ...prefixed('connector', ['catalog', 'grant', 'request-decide', 'revoke']),
    },
    kept: { setup: 'connector', add: 'connector', login: 'connector' },
    usage: 'connector needs list, catalog, grant, revoke, request-decide, setup, add or login.',
    help: true,
  },
  engine: {
    commands: prefixed('engine', [
      'list',
      'status',
      'accounts',
      'quota',
      'account-add',
      'account-rename',
      'account-remove',
      'approvals',
      'tools',
      'tool',
      'login',
      'login-cancel',
      'models',
      'use',
    ]),
    usage:
      'engine needs list, status, accounts, quota, account-add, account-rename, account-remove, approvals, tools, tool, login, login-cancel, models or use.',
    help: true,
  },
  host: {
    commands: prefixed('host', ['revoke-browser-sessions']),
    usage: 'host takes revoke-browser-sessions.',
    help: true,
  },
};

const own = (table: Readonly<Record<string, string>> | undefined, key: string | undefined) =>
  table !== undefined && key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

export interface CliInvocation {
  command: string | undefined;
  rest: string[];
  usage?: string;
}

export function resolveCliInvocation(positionals: readonly string[], help: boolean): CliInvocation {
  const [command, ...rest] = positionals;
  if (command === 'activity' && rest[0] === 'list') return { command, rest: rest.slice(1) };
  const nested = command === 'market';
  const name = nested ? 'market skills' : command;
  const family =
    name !== undefined && Object.hasOwn(CLI_FAMILIES, name) ? CLI_FAMILIES[name] : undefined;
  if (family === undefined) return { command, rest };
  const words = nested ? rest.slice(1) : rest;
  const action = nested && rest[0] !== 'skills' ? undefined : words[0];
  const resolved = own(family.commands, action);
  if (resolved !== undefined) return { command: resolved, rest: words.slice(1) };
  const kept = own(family.kept, action);
  if (kept !== undefined) return { command: kept, rest };
  return { command, rest, ...(help && family.help ? {} : { usage: family.usage }) };
}

const firstWord = (rest: readonly string[]) => rest.slice(0, 1);

export const CLI_ACTION_WORDS: Readonly<
  Record<string, (rest: readonly string[]) => readonly string[]>
> = {
  'approval-template': firstWord,
  'bot-access': firstWord,
  'bot-lan': firstWord,
  channels: firstWord,
  cloud: firstWord,
  connection: firstWord,
  'connection-host': (rest) => rest.slice(1, 2),
  connector: firstWord,
  'device-lan': firstWord,
  members: firstWord,
  'private-peer': firstWord,
  'private-route': firstWord,
  relationships: firstWord,
  roles: firstWord,
  'settings-set': firstWord,
  spaces: firstWord,
  'team-mode': (rest) => rest.slice(0, rest[0] === 'owner-sign-in' ? 2 : 1),
};

function resolveArgv(argv: readonly string[]): { command: string; rest: string[] } | undefined {
  let parsed: ReturnType<typeof parseBotCliArgs>;
  try {
    parsed = parseBotCliArgs(argv);
  } catch {
    return undefined;
  }
  const { command, rest, usage } = resolveCliInvocation(
    parsed.positionals,
    parsed.values.help === true,
  );
  if (command === undefined || usage !== undefined) return undefined;
  const canonical = canonicalCliCommandName(command);
  return hasCliDeclaration(canonical) ? { command: canonical, rest } : undefined;
}

export function resolvedCliCommand(argv: readonly string[]): string | undefined {
  return resolveArgv(argv)?.command;
}

export function resolvedCliAction(argv: readonly string[]): string | undefined {
  const resolved = resolveArgv(argv);
  if (resolved === undefined) return undefined;
  const { command, rest } = resolved;
  if (!Object.hasOwn(CLI_ACTION_WORDS, command)) return command;
  const words = CLI_ACTION_WORDS[command]!(rest).map((word) => word.trim());
  return words.length > 0 && words.every((word) => /^[a-z][a-z-]{0,39}$/u.test(word))
    ? [command, ...words].join(' ')
    : undefined;
}
