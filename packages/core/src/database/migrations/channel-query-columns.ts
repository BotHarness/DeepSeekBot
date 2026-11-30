import type { SchemaMigration } from '../schema.js';

export const CHANNEL_QUERY_COLUMNS_MIGRATION: SchemaMigration = {
  id: 'channel-query-columns',
  module: 'channels',
  description:
    'Project Channel query fields from the stored record and index live Channels and Bot DMs',
  migrate(database) {
    database.exec(`
      ALTER TABLE channel_records ADD COLUMN kind AS
        (CASE WHEN json_valid(record_json, 2) THEN json_extract(record_json, '$.type') END) VIRTUAL;
      ALTER TABLE channel_records ADD COLUMN dm_human_id AS
        (CASE WHEN json_valid(record_json, 2) THEN json_extract(record_json, '$.dmHumanId') END) VIRTUAL;
      ALTER TABLE channel_records ADD COLUMN bot_slug AS
        (CASE WHEN json_valid(record_json, 2) THEN json_extract(record_json, '$.botSlug') END) VIRTUAL;
      ALTER TABLE channel_records ADD COLUMN deleted_at AS
        (CASE WHEN json_valid(record_json, 2) THEN json_extract(record_json, '$.deletedAt') END) VIRTUAL;
      CREATE INDEX channel_records_bot_dm ON channel_records(CAST(bot_slug AS TEXT), dm_human_id)
        WHERE kind = 'dm' AND bot_slug IS NOT NULL;
      CREATE INDEX channel_records_live_kind ON channel_records(deleted_at, kind)
        WHERE deleted_at IS NULL;
      DROP INDEX IF EXISTS channel_bot_human_dms;
    `);
  },
};
