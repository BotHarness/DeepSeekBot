import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { MANAGEMENT_CAPABILITIES, type ManagementCapability } from './management-grants.js';

export const ROUTINE_MANAGEMENT_APPROVAL = '@routine-management';

export interface RoutineManagementApproval {
  readonly ownerHumanId: string;
  readonly capabilities: readonly ManagementCapability[];
  readonly source: 'upgrade' | 'owner';
  readonly enabledAt: string;
}

const Row = z.object({
  ownerHumanId: z.string().min(1),
  capabilities: z.string(),
  source: z.enum(['upgrade', 'owner']),
  enabledAt: z.string(),
});

export function readRoutineManagementApproval(
  db: DatabaseSync,
  botSlug: string,
): RoutineManagementApproval | undefined {
  const row = db
    .prepare(`
      SELECT owner_human_id AS ownerHumanId, capabilities_json AS capabilities,
        source, enabled_at AS enabledAt
      FROM bot_routine_management_approvals WHERE bot_slug = ?
    `)
    .get(botSlug);
  if (row === undefined) return undefined;
  const parsed = Row.parse(row);
  const capabilities = z
    .array(z.enum(MANAGEMENT_CAPABILITIES))
    .parse(JSON.parse(parsed.capabilities));
  return { ...parsed, capabilities };
}

export function writeRoutineManagementApproval(
  db: DatabaseSync,
  botSlug: string,
  entry: Omit<RoutineManagementApproval, 'source'> | undefined,
): boolean {
  return (
    (entry === undefined
      ? db.prepare('DELETE FROM bot_routine_management_approvals WHERE bot_slug = ?').run(botSlug)
      : db
          .prepare(`
            INSERT INTO bot_routine_management_approvals
              (bot_slug, owner_human_id, capabilities_json, source, enabled_at, notice_pending)
            VALUES (?, ?, ?, 'owner', ?, 0)
            ON CONFLICT (bot_slug) DO NOTHING
          `)
          .run(
            botSlug,
            entry.ownerHumanId,
            JSON.stringify(MANAGEMENT_CAPABILITIES.filter((c) => entry.capabilities.includes(c))),
            entry.enabledAt,
          )
    ).changes === 1
  );
}

export function clearRoutineManagementApprovals(db: DatabaseSync): void {
  db.prepare('DELETE FROM bot_routine_management_approvals').run();
}

export function clearRoutineManagementApprovalWithoutGrant(
  db: DatabaseSync,
  botSlug: string,
): void {
  db.prepare(`
    DELETE FROM bot_routine_management_approvals WHERE bot_slug = ?
      AND NOT EXISTS (SELECT 1 FROM bot_management_grants WHERE bot_slug = ?)
  `).run(botSlug, botSlug);
}

export function pendingRoutineManagementNotices(
  db: DatabaseSync,
): { botSlug: string; ownerHumanId: string }[] {
  return z.array(z.object({ botSlug: z.string(), ownerHumanId: z.string() })).parse(
    db
      .prepare(`
          SELECT bot_slug AS botSlug, owner_human_id AS ownerHumanId
          FROM bot_routine_management_approvals WHERE notice_pending = 1 ORDER BY bot_slug
        `)
      .all(),
  );
}

export function claimRoutineManagementNotice(
  db: DatabaseSync,
  botSlug: string,
  ownerHumanId: string,
): boolean {
  return (
    db
      .prepare(`
        UPDATE bot_routine_management_approvals SET notice_pending = 0
        WHERE bot_slug = ? AND owner_human_id = ? AND notice_pending = 1
      `)
      .run(botSlug, ownerHumanId).changes === 1
  );
}

export function routineManagementCovers(
  required: readonly ManagementCapability[],
  live: readonly ManagementCapability[],
  entry: Pick<RoutineManagementApproval, 'capabilities'> | undefined,
): boolean {
  return (
    entry !== undefined &&
    required.length > 0 &&
    required.every(
      (capability) => live.includes(capability) && entry.capabilities.includes(capability),
    )
  );
}
