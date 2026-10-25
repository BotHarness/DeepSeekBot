import { parseAllBotMention } from '../../../../packages/core/src/channels/all-bot-mention';
import type { SelectedMention as BotSelection } from '../../../../packages/client/src/client/mentions';
export type SelectedMention =
  | BotSelection
  | { kind: 'human'; humanId: string; label: string; start: number; end: number };

export interface ReplyTarget {
  id: string;
  name: string;
  body: string;
}
export interface DraftFile {
  id: string;
  name: string;
  uri: string;
  kind: 'image' | 'file';
}
export interface ComposerDraft {
  attempt?: { messageId: string; content: string };
  body: string;
  mentions: SelectedMention[];
  reply?: ReplyTarget;
  files: DraftFile[];
}
const PREFIX = '\u001ecomposer-v1:';
export const emptyComposerDraft: ComposerDraft = { body: '', mentions: [], files: [] };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function decodeComposerDraft(stored: string): ComposerDraft {
  if (!stored.startsWith(PREFIX)) return { body: stored, mentions: [], files: [] };
  try {
    const raw: unknown = JSON.parse(stored.slice(PREFIX.length));
    if (!record(raw) || typeof raw.body !== 'string') return emptyComposerDraft;
    const body = raw.body;
    const mentions: SelectedMention[] = [];
    for (const item of Array.isArray(raw.mentions) ? raw.mentions : []) {
      if (
        !record(item) ||
        typeof item.label !== 'string' ||
        typeof item.start !== 'number' ||
        typeof item.end !== 'number' ||
        !Number.isInteger(item.start) ||
        !Number.isInteger(item.end) ||
        item.start < 0 ||
        item.end <= item.start ||
        body.slice(item.start, item.end) !== '@' + item.label
      )
        continue;
      const range = { label: item.label, start: item.start, end: item.end };
      if (item.kind === 'human' && typeof item.humanId === 'string' && item.humanId !== '')
        mentions.push({ ...range, kind: 'human', humanId: item.humanId });
      else if (item.kind === undefined && typeof item.botSlug === 'string' && item.botSlug !== '')
        mentions.push({ ...range, botSlug: item.botSlug });
      else if (item.kind === 'all-bots') {
        const selection = parseAllBotMention(item, body);
        mentions.push({ ...range, kind: 'all-bots', preview: selection.preview });
      }
    }
    const files: DraftFile[] = [];
    for (const item of Array.isArray(raw.files) ? raw.files : []) {
      if (
        record(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.uri === 'string' &&
        (item.kind === 'image' || item.kind === 'file')
      )
        files.push({ id: item.id, name: item.name, uri: item.uri, kind: item.kind });
    }
    const reply = raw.reply;
    return {
      body,
      mentions,
      files,
      ...(record(reply) &&
      typeof reply.id === 'string' &&
      typeof reply.name === 'string' &&
      typeof reply.body === 'string'
        ? { reply: { id: reply.id, name: reply.name, body: reply.body } }
        : {}),
    };
  } catch {
    return emptyComposerDraft;
  }
}

export function encodeComposerDraft(draft: ComposerDraft): string {
  const { attempt: _attempt, ...stored } = draft;
  return (
    PREFIX +
    JSON.stringify({
      ...stored,
      ...(stored.reply === undefined
        ? {}
        : { reply: { ...stored.reply, body: stored.reply.body.slice(0, 512) } }),
      files: draft.files.map((file) => ({
        ...file,
        uri: file.uri.startsWith('data:') ? '' : file.uri,
      })),
    })
  );
}
