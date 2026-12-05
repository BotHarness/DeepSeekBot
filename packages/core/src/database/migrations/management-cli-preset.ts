import type { SchemaMigration } from '../schema.js';

export const MANAGEMENT_CLI_PRESET_MIGRATION: SchemaMigration = {
  id: 'management-cli-preset',
  module: 'bots',
  description: 'Apply the routine management approval preset to existing grant holders',
  migrate(db) {
    db.exec(`
      UPDATE persona_bots AS bot SET body = json_set(body,
        '$.managementApprovalUpgrade', json_object(
          'capabilities', (SELECT json_group_array(capability ORDER BY capability)
            FROM bot_management_grants WHERE bot_slug = bot.slug),
          'ownerHumanId', owner_human_id,
          'previousTemplate', json_extract(body, '$.approvalTemplate')
        ),
        '$.approvalTemplate', '@management-cli')
      WHERE EXISTS (SELECT 1 FROM bot_management_grants WHERE bot_slug = bot.slug)
        AND NOT EXISTS (SELECT 1 FROM persona_bot_deletions WHERE slug = bot.slug)
        AND COALESCE(json_extract(body, '$.paused'), 0) = 0
        AND (owner_human_id = (SELECT owner_human_id FROM team_settings)
          OR ((SELECT enabled FROM team_settings) = 1
            AND EXISTS (SELECT 1 FROM humans WHERE human_id = bot.owner_human_id AND status = 'active')
            AND EXISTS (
              SELECT 1 FROM human_roles r JOIN host_roles p ON p.role_id = r.role_id,
                json_each(p.permissions_json) permission
              WHERE r.human_id = bot.owner_human_id AND permission.value = 'bots.manageGrants'
            )
            AND NOT EXISTS (
              SELECT 1 FROM human_roles r JOIN host_roles p ON p.role_id = r.role_id,
                json_each(p.denied_permissions_json) permission
              WHERE r.human_id = bot.owner_human_id AND permission.value = 'bots.manageGrants'
            )));
    `);
  },
};
