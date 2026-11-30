import { expect, it } from 'vitest';
import { HUMAN_BOT_DM_SQL, LIST_LIVE_CHANNELS_SQL } from '../src/channels/record-queries.js';
import { attachOperationalModule, mountOperationalDatabase } from '../src/database/owner.js';
import { BOT_HARNESS_SCHEMA_PLAN } from '../src/database/schema-plan.js';
import { defineSchemaPlan } from '../src/database/schema.js';
import { DM_REPLIES_SQL } from '../src/features/activity/human-attention-query.js';
import { createTempRoot } from './helpers.js';

const plan = BOT_HARNESS_SCHEMA_PLAN;
const beforeColumns = defineSchemaPlan(
  plan.migrations.filter(
    ({ generation }) => generation < plan.generationOf('channel-query-columns'),
  ),
);

const columns = [
  ['kind', 'type'],
  ['dm_human_id', 'dmHumanId'],
  ['bot_slug', 'botSlug'],
  ['deleted_at', 'deletedAt'],
];

function withDatabase<T>(
  dshHome: string,
  schemaPlan: typeof plan,
  run: (port: ReturnType<typeof attachOperationalModule>) => T,
): T {
  const owner = mountOperationalDatabase({ dshHome, schemaPlan });
  try {
    expect(owner.mode, owner.recovery?.message).toBe('ready');
    expect(owner.generation).toBe(schemaPlan.targetGeneration);
    return run(attachOperationalModule(owner, 'channel-query-columns-test'));
  } finally {
    owner.close();
  }
}

it('upgrades malformed Channel JSON and keeps generated values safe on subsequent writes', () => {
  const home = createTempRoot('bh-channel-json-upgrade-');
  withDatabase(home, beforeColumns, (port) =>
    port.transaction((db) =>
      db.exec(`
        DROP INDEX channel_bot_human_dms;
        INSERT INTO channel_records (channel_id, record_json) VALUES
          ('damaged', '{'), ('valid', '{"type":"dm","botSlug":"bot"}');
      `),
    ),
  );

  withDatabase(home, plan, (port) =>
    port.transaction((db) => {
      const rows = db.prepare(`
        SELECT channel_id, record_json, kind, dm_human_id, bot_slug, deleted_at
          FROM channel_records ORDER BY channel_id
      `);
      expect(rows.all()).toEqual([
        {
          channel_id: 'damaged',
          record_json: '{',
          kind: null,
          dm_human_id: null,
          bot_slug: null,
          deleted_at: null,
        },
        {
          channel_id: 'valid',
          record_json: '{"type":"dm","botSlug":"bot"}',
          kind: 'dm',
          dm_human_id: null,
          bot_slug: 'bot',
          deleted_at: null,
        },
      ]);
      db.exec(`
        UPDATE channel_records SET record_json = '{"type":"group"}' WHERE channel_id = 'damaged';
        UPDATE channel_records SET record_json = '[' WHERE channel_id = 'valid';
        INSERT INTO channel_records (channel_id, record_json) VALUES ('other', 'broken');
      `);
      expect(
        rows.all().map(({ channel_id, kind, bot_slug }) => [channel_id, kind, bot_slug]),
      ).toEqual([
        ['damaged', 'group', null],
        ['other', null, null],
        ['valid', null, null],
      ]);
    }),
  );
});

it.each(columns)(
  '%s preserves the JSON extraction value, storage class and comparisons',
  (column, key) => {
    withDatabase(createTempRoot('bh-channel-json-values-'), plan, (port) =>
      port.transaction((db) => {
        const insert = db.prepare(
          'INSERT INTO channel_records (channel_id, record_json) VALUES (?, ?)',
        );
        insert.run('missing', '{}');
        insert.run('json5', `{${key}: '1'}`);
        const values = [null, '1', 1, -2.5, true, false, '', 'dm', ['1'], { value: 1 }];
        for (const [index, value] of values.entries())
          insert.run(String(index), JSON.stringify({ [key]: value }));

        db.exec("CREATE TEMP TABLE comparison (value TEXT); INSERT INTO comparison VALUES ('1')");
        const read = (expression: string, textComparison: string) =>
          db
            .prepare(`
        SELECT channel_id, ${expression} AS value, typeof(${expression}) AS storage_class,
          ${expression} IS NULL AS missing, ${expression} = 1 AS numeric_match,
          ${expression} = '1' AS literal_match, ${textComparison} = p.value AS text_column_match
          FROM channel_records CROSS JOIN comparison p ORDER BY channel_id
      `)
            .all();
        const original = `json_extract(record_json, '$.${key}')`;
        expect(read(column, `+${column}`)).toEqual(read(original, original));
        expect(read(column, `CAST(${column} AS TEXT)`)).toEqual(read(original, original));
      }),
    );
  },
);

it('uses the generated indexes in the DM lookup, DM reply list and Channel list', () => {
  withDatabase(createTempRoot('bh-channel-query-plans-'), plan, (port) =>
    port.read((db) => {
      expect(
        db.prepare(`EXPLAIN QUERY PLAN ${HUMAN_BOT_DM_SQL}`).all('bot', 'local-human'),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ detail: expect.stringContaining('channel_records_bot_dm') }),
        ]),
      );
      expect(
        db
          .prepare(`EXPLAIN QUERY PLAN ${DM_REPLIES_SQL}`)
          .all({ humanId: 'local-human' }, '[]', null, null, null, null, 20),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ detail: expect.stringContaining('channel_records_live_kind') }),
        ]),
      );
      expect(db.prepare(`EXPLAIN QUERY PLAN ${LIST_LIVE_CHANNELS_SQL}`).all()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ detail: expect.stringContaining('channel_records_live_kind') }),
        ]),
      );
    }),
  );
});
