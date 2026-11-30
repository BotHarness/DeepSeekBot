import type { DatabaseSync } from 'node:sqlite';

export const LIST_LIVE_CHANNELS_SQL =
  'SELECT channel_id, record_json FROM channel_records WHERE deleted_at IS NULL';

export const HUMAN_BOT_DM_SQL = `SELECT c.channel_id, c.record_json
  FROM channel_records c JOIN persona_bots b ON b.slug = CAST(c.bot_slug AS TEXT)
  WHERE c.kind = 'dm' AND c.bot_slug IS NOT NULL AND b.slug = ?
    AND c.deleted_at IS NULL
    AND coalesce(c.dm_human_id, b.owner_human_id) = coalesce(?, b.owner_human_id)
  ORDER BY c.channel_id LIMIT 1`;

export function participantDmId(
  db: DatabaseSync,
  slug: string,
  humanId: string,
): string | undefined {
  const row = db
    .prepare(`SELECT channel_id FROM channel_records
      WHERE kind = 'dm' AND bot_slug = ?1 AND CAST(bot_slug AS TEXT) = ?1
        AND dm_human_id = ?2 LIMIT 1`)
    .get(slug, humanId);
  return typeof row?.channel_id === 'string' ? row.channel_id : undefined;
}

export function principalDmId(
  db: DatabaseSync,
  slug: string,
  ownerHumanId: string | null,
): string | undefined {
  const row = db
    .prepare(`SELECT channel_id FROM channel_records
      WHERE kind = 'dm' AND bot_slug = ?1 AND CAST(bot_slug AS TEXT) = ?1
        AND coalesce(dm_human_id, ?2) = ?2 ORDER BY channel_id LIMIT 1`)
    .get(slug, ownerHumanId);
  return typeof row?.channel_id === 'string' ? row.channel_id : undefined;
}

export function ownedGroupNames(db: DatabaseSync, humanId: string) {
  return db
    .prepare(`SELECT channel_id AS channelId, json_extract(record_json, '$.name') AS name
      FROM channel_records WHERE kind = 'group' AND owner_human_id = ? ORDER BY channel_id`)
    .all(humanId);
}

export function liveLocalGroupSummaries(db: DatabaseSync) {
  return db
    .prepare(`SELECT channel_id AS id, json_extract(record_json, '$.name') AS name,
      coalesce(json_extract(visibility_json, '$.kind'), 'private') AS visibility,
      owner_human_id AS owner FROM channel_records
      WHERE kind = 'group' AND deleted_at IS NULL
        AND json_extract(record_json, '$.remoteBot') IS NULL
      ORDER BY json_extract(record_json, '$.updatedAt') DESC, channel_id`)
    .all();
}

export function disbandedGroupIds(db: DatabaseSync): Set<string> {
  return new Set(
    db
      .prepare(`SELECT channel_id FROM channel_records
        WHERE kind = 'group' AND deleted_at IS NOT NULL AND json_extract(record_json, '$.name') = ''`)
      .all()
      .map((row) => String(row.channel_id)),
  );
}

export function hasForeignDmForBot(db: DatabaseSync, humanId: string, slug: string): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM channel_records c WHERE c.kind = 'dm' AND c.dm_human_id <> ?
        AND EXISTS (SELECT 1 FROM json_each(c.record_json, '$.members') m WHERE m.value = ?)
        LIMIT 1`)
      .get(humanId, slug) !== undefined
  );
}

export function foreignDmBotSlugs(db: DatabaseSync, humanId: string) {
  return db
    .prepare(`SELECT DISTINCT m.value AS slug FROM channel_records c, json_each(c.record_json, '$.members') m
      WHERE c.kind = 'dm' AND c.dm_human_id <> ?`)
    .all(humanId);
}
