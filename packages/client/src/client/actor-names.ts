import type { BotHarnessTranslate } from './locale.js';
import { OWNER_HUMAN_ID } from './self-human.js';
import type { BotSummary, ChannelHumanMember, ChannelMessage } from './store.js';

const UNNAMED_HUMAN = 'Human';

export function humanName(
  human: { humanId?: string; displayName?: string; deleted?: boolean },
  members: readonly ChannelHumanMember[] | undefined,
  self: string,
  t: BotHarnessTranslate,
): string {
  if (human.deleted === true) return t('team.deletedMember');
  const humanId = human.humanId ?? OWNER_HUMAN_ID;
  const name =
    members?.find((member) => member.humanId === humanId)?.displayName ??
    human.displayName ??
    UNNAMED_HUMAN;
  if (name !== UNNAMED_HUMAN) return name;
  if (humanId === self) return t('channelActivity.human');
  return humanId === OWNER_HUMAN_ID ? t('team.members.owner') : name;
}

export function currentMentionLabel(
  mention:
    | NonNullable<ChannelMessage['mentions']>[number]
    | NonNullable<ChannelMessage['humanMentions']>[number],
  bots: readonly BotSummary[],
  humans: readonly ChannelHumanMember[],
): string {
  return 'humanId' in mention
    ? (humans.find((member) => member.humanId === mention.humanId)?.displayName ?? mention.label)
    : (bots.find((bot) => bot.slug === mention.botSlug)?.displayName ?? mention.label);
}
