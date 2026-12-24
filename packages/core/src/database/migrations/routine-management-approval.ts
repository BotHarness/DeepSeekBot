import type { SchemaMigration } from '../schema.js';

export const ROUTINE_MANAGEMENT_APPROVAL_MIGRATION: SchemaMigration = {
  id: 'routine-management-approval',
  module: 'bots',
  description:
    'Keep routine management commands on auto approval for existing grant holders, capped at the grants they held',
  migrate(db) {
    db.exec(`
      CREATE TABLE bot_routine_management_approvals (
        bot_slug TEXT PRIMARY KEY REFERENCES persona_bots(slug) ON DELETE CASCADE,
        owner_human_id TEXT NOT NULL,
        capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json)),
        source TEXT NOT NULL CHECK (source IN ('upgrade', 'owner')),
        enabled_at TEXT NOT NULL,
        notice_pending INTEGER NOT NULL CHECK (notice_pending IN (0, 1))
      ) STRICT;
      INSERT INTO bot_routine_management_approvals
        (bot_slug, owner_human_id, capabilities_json, source, enabled_at, notice_pending)
      SELECT bot.slug, bot.owner_human_id,
        (SELECT json_group_array(capability) FROM (
          SELECT capability FROM bot_management_grants WHERE bot_slug = bot.slug ORDER BY capability
        )),
        'upgrade', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1
      FROM persona_bots AS bot
      WHERE EXISTS (SELECT 1 FROM bot_management_grants WHERE bot_slug = bot.slug)
        AND NOT EXISTS (SELECT 1 FROM persona_bot_deletions WHERE slug = bot.slug)
        AND COALESCE(json_extract(bot.body, '$.paused'), 0) = 0
        AND (bot.owner_human_id = (SELECT owner_human_id FROM team_settings)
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
