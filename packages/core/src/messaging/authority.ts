import type { OperationalDatabaseModulePort } from '../database/owner.js';
import type { ToolApprovalActor } from '../workspaces/tool-approval-actor.js';
import {
  assertMessagingIdentity,
  readMessagingIdentity,
  type MessagingIdentity,
} from './identity.js';
import type { BotPairing, PairingCapability, PairingRequest } from './pairing.js';
import {
  isMessagingPlatform,
  messagingPlatform,
  type MessagingPlatformId,
} from './platforms/index.js';
import { z } from 'zod';
import {
  MessagingError,
  MessagingProviderError,
  type MessagingProvider,
  type MessagingReplyRoute,
} from './provider.js';

export interface InteractionGrant {
  botSlug: string;
  bindingId: string;
  pairingId: string;
  pairingRevision: number;
}

export interface InteractionSource {
  providerId: string;
  botId: string;
  fingerprint: string;
  actorId: string;
  conversationId: string;
  messageId: string;
}

export interface InteractionDestination {
  kind: 'group';
  conversationId: string;
  reply: MessagingReplyRoute;
}

export interface InteractionPlacement {
  destination?: InteractionDestination;
  group?: { name?: string };
}

export interface InteractionContext {
  identity: MessagingIdentity;
  platform: MessagingPlatformId;
  paired: PairingRequest;
  provider: MessagingProvider;
}

export type SettleAction = 'approve' | 'reject' | 'answer';
export type RuleAction = 'preview-rule' | 'confirm-rule' | 'use-rule';

export interface SettleScope {
  grant: InteractionGrant;
  expected: { conversationId: string; shared: boolean };
}

export interface RuleActor {
  actorId: string;
  pairingId: string;
}

export interface RuleScope {
  botSlug: string;
  bindingId: string;
  fingerprint: string;
}

export interface InteractionAuthority {
  context(grant: InteractionGrant): InteractionContext;
  authorize(
    actor: InteractionSource,
    action: SettleAction,
    scope: SettleScope,
  ): ToolApprovalActor | undefined;
  authorize(actor: RuleActor, action: RuleAction, scope: RuleScope): boolean;
  placement(
    grant: InteractionGrant,
    at: { channelId: string; sessionId: string },
    kind: 'approval' | 'question',
  ): InteractionPlacement;
}

const groupSourcePayload = z.object({
  external: z.object({
    conversationName: z.string().optional(),
    event: z.object({
      channel: z.string(),
      botId: z.string(),
      fingerprint: z.string(),
      conversation: z.object({
        kind: z.literal('group'),
        id: z.string().min(1),
        name: z.string().optional(),
      }),
      reply: z.object({
        messageId: z.string(),
        conversationId: z.string(),
        actorId: z.string(),
        threadId: z.string().optional(),
        rootId: z.string().optional(),
        parentId: z.string().optional(),
      }),
    }),
  }),
});

const placedInGroup = (kind: 'approval' | 'question', setting: boolean | null): boolean =>
  kind === 'approval' ? setting === true : setting !== false;

const CAPABILITIES: Readonly<Record<SettleAction | RuleAction, readonly PairingCapability[]>> = {
  approve: ['approve'],
  reject: ['reject'],
  answer: ['answer'],
  'preview-rule': ['approve', 'save-rules'],
  'confirm-rule': ['approve', 'save-rules'],
  'use-rule': ['approve', 'save-rules'],
};

const isSettle = (
  input: [InteractionSource, SettleAction, SettleScope] | [RuleActor, RuleAction, RuleScope],
): input is [InteractionSource, SettleAction, SettleScope] => 'grant' in input[2];

export function createInteractionAuthority(options: {
  database: OperationalDatabaseModulePort;
  pairing: BotPairing;
  provider(id: string): MessagingProvider;
  turnSources?(botSlug: string, sessionId: string): readonly string[] | undefined;
  isBotActive(slug: string): boolean;
}): InteractionAuthority {
  const context = (grant: InteractionGrant): InteractionContext => {
    if (!options.isBotActive(grant.botSlug)) throw new MessagingError('bot-unavailable');
    const identity = options.database.read((db) => assertMessagingIdentity(db, grant.bindingId));
    const platform = identity.platform;
    if (
      identity.botSlug !== grant.botSlug ||
      !isMessagingPlatform(platform) ||
      !messagingPlatform(platform).features.interactions
    )
      throw new MessagingError('untrusted-source');
    const paired = options.pairing.list(grant.botSlug).find((item) => item.id === grant.pairingId);
    if (
      !paired ||
      paired.status !== 'approved' ||
      paired.bindingId !== identity.id ||
      paired.revision !== grant.pairingRevision
    )
      throw new MessagingError('pairing-unauthorized');
    return { identity, platform, paired, provider: options.provider(identity.providerId) };
  };
  const settle = (
    source: InteractionSource,
    action: SettleAction,
    { grant, expected }: SettleScope,
  ): ToolApprovalActor | undefined => {
    try {
      const { identity, platform } = context(grant);
      const current = options.pairing.assert(
        grant.botSlug,
        identity.id,
        source.actorId,
        CAPABILITIES[action][0]!,
        expected.shared ? undefined : grant.pairingId,
      );
      if (
        identity.providerId !== source.providerId ||
        identity.accountRef !== source.botId ||
        identity.fingerprint !== source.fingerprint ||
        expected.conversationId !== source.conversationId ||
        (expected.shared && identity.groupInteractions === false) ||
        (!expected.shared &&
          (current.revision !== grant.pairingRevision ||
            current.conversationId !== source.conversationId))
      )
        return undefined;
      return {
        platform,
        bindingId: identity.id,
        fingerprint: source.fingerprint,
        actorId: source.actorId,
        pairingId: current.id,
        pairingRevision: current.revision,
        conversationId: source.conversationId,
        messageId: source.messageId,
      };
    } catch {
      return undefined;
    }
  };
  const mayHoldRule = (actor: RuleActor, action: RuleAction, scope: RuleScope): boolean => {
    try {
      if (action === 'use-rule') {
        const identity = options.database.read((db) => readMessagingIdentity(db, scope.bindingId));
        if (
          identity.botSlug !== scope.botSlug ||
          identity.platform !== 'feishu' ||
          identity.fingerprint !== scope.fingerprint ||
          !identity.enabled ||
          identity.revokedAt
        )
          return false;
      }
      for (const capability of CAPABILITIES[action])
        options.pairing.assert(
          scope.botSlug,
          scope.bindingId,
          actor.actorId,
          capability,
          actor.pairingId,
        );
      return true;
    } catch (error) {
      if (!(error instanceof MessagingError)) throw error;
      return false;
    }
  };
  function authorize(
    actor: InteractionSource,
    action: SettleAction,
    scope: SettleScope,
  ): ToolApprovalActor | undefined;
  function authorize(actor: RuleActor, action: RuleAction, scope: RuleScope): boolean;
  function authorize(
    ...input: [InteractionSource, SettleAction, SettleScope] | [RuleActor, RuleAction, RuleScope]
  ) {
    return isSettle(input) ? settle(...input) : mayHoldRule(...input);
  }
  return {
    context,
    placement(grant, at, kind) {
      try {
        const { identity, platform } = context(grant);
        const turn = options.turnSources?.(grant.botSlug, at.sessionId);
        const rows = options.database.read((db) =>
          turn?.length
            ? (db
                .prepare(
                  `SELECT payload_json FROM source_events WHERE bot_slug = ? AND source_kind = 'bridge-message' AND source_event_id IN (${turn.map(() => '?').join(', ')}) ORDER BY rowid DESC`,
                )
                .all(grant.botSlug, ...turn) as { payload_json: string | null }[])
            : (db
                .prepare(
                  "SELECT e.payload_json FROM source_events e LEFT JOIN channel_placements p ON p.source_event_id = e.source_event_id AND p.channel_id = ? WHERE e.bot_slug = ? AND e.source_kind IN ('human-message', 'bridge-message') AND (p.channel_id IS NOT NULL OR e.channel_id = ?) AND json_extract(e.payload_json, '$.userQuestionResolution') IS NULL AND json_extract(e.payload_json, '$.toolApprovalDecision') IS NULL ORDER BY p.revision IS NULL, p.revision DESC, e.rowid DESC LIMIT 1",
                )
                .all(at.channelId, grant.botSlug, at.channelId) as {
                payload_json: string | null;
              }[]),
        );
        for (const row of rows) {
          const parsed = row.payload_json
            ? groupSourcePayload.safeParse(JSON.parse(row.payload_json))
            : undefined;
          const external = parsed?.success ? parsed.data.external : undefined;
          const event = external?.event;
          if (
            event &&
            event.channel === platform &&
            event.botId === identity.accountRef &&
            event.fingerprint === identity.fingerprint
          ) {
            const name =
              event.conversation.name ||
              (external.conversationName === event.conversation.id
                ? undefined
                : external.conversationName);
            return {
              group: name ? { name } : {},
              ...(placedInGroup(kind, identity.groupInteractions)
                ? {
                    destination: {
                      kind: 'group' as const,
                      conversationId: event.conversation.id,
                      reply: event.reply as MessagingReplyRoute,
                    },
                  }
                : {}),
            };
          }
        }
        return {};
      } catch {
        return {};
      }
    },
    authorize,
  };
}

const GROUP_SEND_FAILURES = new Set([
  'stale-route',
  'source-not-found',
  'source-unavailable',
  'capability-unavailable',
  'card-provider-rejected',
  'reply-permission-denied',
  'reply-window-expired',
  'reply-limit-exceeded',
  'send-permission-denied',
  'target-rejected',
]);

export function withoutFailedGroup<T extends { destination?: InteractionDestination }>(
  value: T,
  error: unknown,
): T {
  if (
    !value.destination ||
    !(error instanceof MessagingProviderError) ||
    error.disposition !== 'not-started' ||
    !GROUP_SEND_FAILURES.has(error.code)
  )
    return value;
  const { destination: _destination, ...rest } = value;
  return rest as T;
}
