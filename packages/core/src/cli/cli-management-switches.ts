import { CliLiveError } from './cli-live-error.js';

function usage(message: string): never {
  throw new CliLiveError('usage', message);
}

export function validateManagementSwitch(
  command: string,
  rest: readonly string[],
  confirmed: boolean,
): void {
  if (command === 'bot-grant') {
    if (rest[1] !== 'manage-app' && rest[1] !== 'manage-bots')
      usage('bot-grant needs manage-app or manage-bots.');
    if (rest[2] !== 'on' && rest[2] !== 'off') usage('bot-grant needs on or off.');
    if (rest[2] === 'on' && !confirmed)
      usage(
        rest[1] === 'manage-app'
          ? "manage-app lets the Bot change settings and models, run diagnostics and maintenance, create Bots and manage Channels through the CLI in its Human DM; a member's Bot can only create Bots and share Bot drafts. Writes follow its Approval Template. Pass --confirm."
          : "manage-bots lets the Bot change other Bots' profiles, edit their Memory and lease their Memory for comparison; Memory edits always need your decision. Pass --confirm.",
      );
  }
  if (command === 'bot-routine-approval-set') {
    if (rest[1] !== 'on' && rest[1] !== 'off') usage('bot-routine-approval-set needs on or off.');
    if (rest[1] === 'on' && !confirmed)
      usage(
        "Routine management commands let the management writes you ask for in the Bot's DM run without a card, within its current grants. Commands that always ask still ask. Pass --confirm.",
      );
  }
}
