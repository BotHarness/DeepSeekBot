import {
  activeMentionQuery,
  rebaseMentions,
  type MentionQuery,
} from '../../../../../packages/client/src/client/mentions';
import type { RosterBot } from '../../host/client';
import type { MessageTags } from '../../host/conversation';
import type { WireAllBotPreview } from '../../host/wire';
import type { SelectedMention } from '../../host/composer-draft';

export { activeMentionQuery, rebaseMentions, type MentionQuery };
export type { SelectedMention } from '../../host/composer-draft';

export type MentionCandidate =
  | { kind: 'bot'; bot: RosterBot }
  | { kind: 'human'; humanId: string; label: string }
  | { kind: 'all'; label: string; preview: WireAllBotPreview };

const MAX_CANDIDATES = 8;

export function mentionCandidates(
  members: readonly RosterBot[],
  query: MentionQuery | undefined,
  mentions: readonly SelectedMention[],
  all: { label: string; preview: WireAllBotPreview | undefined },
  humans: readonly { humanId: string; displayName: string }[] = [],
): MentionCandidate[] {
  if (query === undefined) return [];
  const needle = query.query.toLocaleLowerCase();
  const bots = members
    .filter(
      (bot) =>
        !bot.paused &&
        (bot.displayName.toLocaleLowerCase().includes(needle) ||
          bot.slug.toLocaleLowerCase().includes(needle)),
    )
    .slice(0, MAX_CANDIDATES)
    .map((bot): MentionCandidate => ({ kind: 'bot', bot }));
  const offerAll =
    all.preview !== undefined &&
    all.preview.recipients.length > 0 &&
    !mentions.some((item) => item.kind === 'all-bots') &&
    [all.label.toLocaleLowerCase(), 'all', '所有'].some((name) => name.includes(needle));
  const people: MentionCandidate[] = humans
    .filter((human) => human.displayName.toLocaleLowerCase().includes(needle))
    .map((human) => ({ kind: 'human', humanId: human.humanId, label: human.displayName }));
  const named = [...bots, ...people];
  return offerAll && all.preview !== undefined
    ? [{ kind: 'all', label: all.label, preview: all.preview }, ...named]
    : named;
}

export function chooseMention(
  value: string,
  mentions: readonly SelectedMention[],
  query: MentionQuery,
  candidate: MentionCandidate,
): { value: string; mentions: SelectedMention[]; caret: number } {
  const label = candidate.kind === 'bot' ? candidate.bot.displayName : candidate.label;
  const end = query.start + label.length + 1;
  const trailing = value[query.end] === ' ' ? '' : ' ';
  const next = value.slice(0, query.start) + '@' + label + trailing + value.slice(query.end);
  const range = { label, start: query.start, end };
  const selected: SelectedMention =
    candidate.kind === 'bot'
      ? { ...range, botSlug: candidate.bot.slug }
      : candidate.kind === 'human'
        ? { ...range, kind: 'human', humanId: candidate.humanId }
        : { ...range, kind: 'all-bots', preview: candidate.preview };
  return {
    value: next,
    mentions: [...rebaseMentions(value, next, mentions), selected].sort(
      (a, b) => a.start - b.start,
    ),
    caret: end + trailing.length,
  };
}

export function mentionAtCaret(
  value: string,
  mentions: readonly SelectedMention[],
  caret: number | undefined,
  candidate: Exclude<MentionCandidate, { kind: 'all' }>,
) {
  const position =
    caret !== undefined && caret >= 0 && caret <= value.length ? caret : value.length;
  const duplicate = mentions.some(
    (item) =>
      value.slice(item.start, item.end) === '@' + item.label &&
      (candidate.kind === 'human'
        ? item.kind === 'human' && item.humanId === candidate.humanId
        : item.kind === undefined && item.botSlug === candidate.bot.slug),
  );
  if (duplicate) return { value, mentions: [...mentions], caret: position };
  return chooseMention(value, mentions, { start: position, end: position, query: '' }, candidate);
}

export function submittedMessage(
  draft: string,
  mentions: readonly SelectedMention[],
): { body: string; tags: MessageTags } {
  const body = draft.trim();
  const leftTrim = draft.length - draft.trimStart().length;
  const kept = mentions.flatMap((token) => {
    const start = token.start - leftTrim;
    const end = token.end - leftTrim;
    return start >= 0 && body.slice(start, end) === '@' + token.label
      ? [{ ...token, start, end }]
      : [];
  });
  const all = kept.find((item) => item.kind === 'all-bots');
  const named = kept.flatMap((item) =>
    item.kind !== undefined
      ? []
      : [{ botSlug: item.botSlug, label: item.label, start: item.start, end: item.end }],
  );
  const humans = kept.flatMap((item) =>
    item.kind === 'human'
      ? [{ humanId: item.humanId, label: item.label, start: item.start, end: item.end }]
      : [],
  );
  return {
    body,
    tags: {
      ...(named.length === 0 ? {} : { mentions: named }),
      ...(humans.length === 0 ? {} : { humanMentions: humans }),
      ...(all?.kind === 'all-bots'
        ? {
            allBotMention: {
              start: all.start,
              end: all.end,
              label: all.label,
              preview: all.preview,
            },
          }
        : {}),
    },
  };
}
