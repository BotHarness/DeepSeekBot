import type { DatabaseSync } from 'node:sqlite';
import { MANAGEMENT_CLI_PRESET } from '../kernel/management-approval-preset.js';

export function claimManagementApprovalUpgradeNotice(
  db: DatabaseSync,
  botSlug: string,
  ownerHumanId: string,
): boolean {
  return (
    db
      .prepare(`
    UPDATE persona_bots
    SET body = json_set(body, '$.managementApprovalUpgrade.notified', json('true'))
    WHERE slug = ?
      AND owner_human_id = ?
      AND json_extract(body, '$.approvalTemplate') = ?
      AND json_extract(body, '$.managementApprovalUpgrade.ownerHumanId') = ?
      AND json_extract(body, '$.managementApprovalUpgrade.notified') IS NULL
  `)
      .run(botSlug, ownerHumanId, MANAGEMENT_CLI_PRESET, ownerHumanId).changes === 1
  );
}
