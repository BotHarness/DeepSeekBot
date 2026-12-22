import { createHash, randomUUID } from 'node:crypto';

import type { ConnectorRuleName } from '@botharness/host-protocol/connector-rule';

import type { ChannelMessage } from '../channels/channel.js';
import { OWNER_HUMAN_CONTEXT } from '../humans/context.js';
import {
  approvalSessionExcerpt,
  reviewerCallInput,
  type ApprovalReview,
  type ApprovalReviewResult,
} from './approval-reviewer.js';
import type { ApprovalChannels, ToolAutoApproval, TrackedCall } from './tool-approval-types.js';
import { ROUTINE_MANAGEMENT_APPROVAL } from '../bots/routine-management-approval.js';

export const ROUTINE_MANAGEMENT_REVIEW = {
  name: ROUTINE_MANAGEMENT_APPROVAL,
  text: 'Routine management commands: a management write covered by this Bot’s live grants and its entry.',
} as const;

function routineManagementCheck(
  tracked: TrackedCall,
): { template: typeof ROUTINE_MANAGEMENT_REVIEW; covered: () => boolean } | undefined {
  const entry = tracked.managementCli;
  if (entry === undefined) return undefined;
  const covered = () => {
    try {
      return entry.routineCovered();
    } catch {
      return false;
    }
  };
  return covered() ? { template: ROUTINE_MANAGEMENT_REVIEW, covered } : undefined;
}

export interface ReviewSelection {
  template?: { name: string; text: string } | undefined;
  covered?: () => boolean;
}

export function selectReviewTemplate(
  tracked: TrackedCall,
  autoApproval: ToolAutoApproval | undefined,
): ReviewSelection {
  const routine = routineManagementCheck(tracked);
  if (routine !== undefined) return routine;
  try {
    return { template: autoApproval?.template(tracked.botSlug) };
  } catch {
    tracked.approvalReview = {
      kind: 'template-unavailable',
      reason: 'The selected approval template could not be read.',
    };
    try {
      autoApproval?.log({
        botSlug: tracked.botSlug,
        template: '',
        toolName: tracked.toolName,
        outcome: 'ask-human',
        latencyMs: 0,
        fallback: 'selected-template-unavailable',
      });
    } catch {}
    return {};
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
  );
}

function canonicalInput(input: string): string {
  try {
    return JSON.stringify(canonical(JSON.parse(input)));
  } catch {
    return input;
  }
}

export function approvalOverrideKey(call: {
  sessionId: string;
  toolName: string;
  input: string;
}): string {
  return JSON.stringify([call.sessionId, call.toolName, canonicalInput(call.input)]);
}

function connectorNames(tracked: TrackedCall): ConnectorRuleName[] | undefined {
  return tracked.connectorActions === undefined
    ? undefined
    : tracked.connectorAction?.actions.map(({ app, action, verb, fields }) => ({
        app,
        action,
        ...(verb === undefined ? {} : { verb }),
        account: fields.find(({ key }) => key === 'account')?.values[0] ?? '',
      }));
}

export async function reviewToolApproval(
  tracked: TrackedCall,
  template: { name: string; text: string },
  channelId: string,
  options: {
    signal: AbortSignal | undefined;
    includeSessionHistory: boolean;
    prefixRule: boolean;
    routineManagement?: (() => boolean) | undefined;
  },
  dependencies: {
    autoApproval: ToolAutoApproval | undefined;
    attention: { warn(message: string): void } | undefined;
    channels: Pick<ApprovalChannels, 'appendMessage'>;
    findTrackedCall(sessionId: string, callId: string): TrackedCall | undefined;
  },
): Promise<'allowed-once' | undefined> {
  const { signal } = options;
  const auto = dependencies.autoApproval;
  if (auto === undefined) return undefined;
  const canRecord = () =>
    !signal?.aborted &&
    dependencies.findTrackedCall(tracked.sessionId, tracked.callId) === tracked &&
    (options.routineManagement === undefined || options.routineManagement());
  template = { ...template };
  const templateVersion = createHash('sha256').update(template.text).digest('hex');
  tracked.approvalReview = {
    kind: 'review',
    template: template.name,
    version: templateVersion,
    reason: 'Automatic review unavailable.',
  };
  const started = Date.now();
  let model: string | undefined;
  let reviewSession: string | undefined;
  const log = (outcome: ApprovalReview['outcome'], fallback?: string) => {
    try {
      auto.log({
        botSlug: tracked.botSlug,
        template: template.name,
        templateVersion,
        toolName: tracked.toolName,
        outcome,
        latencyMs: Date.now() - started,
        ...(model === undefined ? {} : { model }),
        ...(reviewSession === undefined ? {} : { reviewSession }),
        ...(fallback === undefined ? {} : { fallback }),
      });
    } catch {
      try {
        dependencies.attention?.warn('approval-review-log-failed');
      } catch {}
    }
  };
  const recordReview = async (
    outcome: 'allowed' | 'ask-human',
    reason: string,
  ): Promise<boolean> => {
    if (!canRecord()) return false;
    const connector = connectorNames(tracked);
    const record: ChannelMessage = {
      id: randomUUID(),
      at: new Date().toISOString(),
      author: { kind: 'system' },
      body:
        (outcome === 'allowed' ? 'Auto-approved by ' : 'Sent to Human by ') +
        template.name +
        ': ' +
        (connector === undefined ? reason : connector.map(({ app }) => app).join(', ')),
      toolAutoApproval: {
        botSlug: tracked.botSlug,
        sessionId: tracked.sessionId,
        callId: tracked.callId,
        toolName: tracked.toolName,
        input:
          connector === undefined
            ? reviewerCallInput(tracked.toolName, tracked.input)
            : JSON.stringify({ actions: connector }, null, 2),
        ...(connector === undefined ? {} : { connector }),
        template: template.name,
        templateVersion,
        outcome,
        reason,
      },
    };
    try {
      const appended = await dependencies.channels.appendMessage(
        OWNER_HUMAN_CONTEXT,
        channelId,
        record,
        undefined,
        canRecord,
      );
      return appended !== undefined && canRecord();
    } catch {
      return false;
    }
  };
  if (options.routineManagement !== undefined) {
    if (!(await recordReview('allowed', 'Covered by Routine management commands.')))
      return undefined;
    tracked.authorized = options.routineManagement;
    tracked.reviewerApproved = true;
    log('allow');
    return 'allowed-once';
  }
  let review: ApprovalReviewResult;
  try {
    review = await auto.review({
      botSlug: tracked.botSlug,
      ...(options.prefixRule ? { standingShellPrefix: true } : {}),
      template: { ...template, version: templateVersion },
      call: {
        toolName: tracked.toolName,
        input: reviewerCallInput(tracked.toolName, tracked.input),
        cwd: tracked.cwd,
        role: tracked.role,
        channelId,
        ...(tracked.connectorAction === undefined
          ? {}
          : { connectorAction: tracked.connectorAction }),
        ...(tracked.device === undefined
          ? {}
          : { authorization: { device: tracked.device, sessionId: tracked.sessionId } }),
      },
      excerpt: approvalSessionExcerpt(
        options.includeSessionHistory ? tracked.agent.session.snapshotEvents() : [],
        tracked.callId,
        auto.excerptLimits?.(tracked.botSlug),
      ),
      signal: signal ?? new AbortController().signal,
    });
  } catch (error) {
    const failure = error as
      | { code?: unknown; detail?: unknown; model?: unknown; sessionId?: unknown }
      | undefined;
    const code =
      typeof failure?.code === 'string' &&
      [
        'no-model',
        'model-unavailable',
        'settings-invalid',
        'llm-unavailable',
        'timeout',
        'model-error',
        'unparseable',
      ].includes(failure.code)
        ? failure.code
        : 'review-failed';
    tracked.approvalReview = {
      kind: 'review',
      template: template.name,
      version: templateVersion,
      reason: 'Automatic review unavailable (' + code + ').',
      fallback: code,
    };
    if (typeof failure?.model === 'string') model = failure.model;
    if (typeof failure?.sessionId === 'string') reviewSession = failure.sessionId;
    await recordReview('ask-human', tracked.approvalReview.reason);
    log('ask-human', code);
    return undefined;
  }
  model = review.model;
  reviewSession = review.sessionId;
  if (signal?.aborted) {
    log('ask-human', 'cancelled');
    return undefined;
  }
  if (review.outcome !== 'allow') {
    tracked.approvalReview = {
      kind: 'review',
      template: template.name,
      version: templateVersion,
      reason: review.reason,
    };
    await recordReview('ask-human', review.reason);
    log('ask-human');
    return undefined;
  }
  if (options.prefixRule) {
    log(review.outcome);
    return 'allowed-once';
  }
  if (!(await recordReview('allowed', review.reason))) {
    log(review.outcome, 'record-unavailable');
    return undefined;
  }
  log(review.outcome);
  tracked.reviewerApproved = true;
  return 'allowed-once';
}
