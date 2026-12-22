import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkInboxTransitions, scanTransitions } from '../check-inbox-transitions.mjs';

const table = JSON.parse(
  readFileSync(new URL('../inbox-admission-transitions.json', import.meta.url), 'utf8'),
);
const scan = (sql) => scanTransitions('packages/core/src/a.ts', `db.prepare(\`${sql}\`);`, table);
const update = (set, where) => scan(`UPDATE inbox_admissions SET ${set} WHERE ${where}`);

describe('Inbox Admission transition lint', () => {
  it('accepts every update in the repository', () => {
    const { updates, errors } = checkInboxTransitions();
    expect(errors).toEqual([]);
    expect(updates).toBeGreaterThan(40);
  });

  it('accepts a listed transition and ignores updates of other columns', () => {
    expect(update("attempt_state = 'running'", "attempt_state = 'pending'")).toEqual({
      updates: 1,
      errors: [],
    });
    expect(update('last_error = NULL', 'bot_slug = ?').updates).toBe(0);
  });

  it('refuses to reopen a handled Admission', () => {
    for (const where of [
      "attempt_state <> 'needs-repair'",
      'bot_slug = ?',
      "attempt_state = 'pending' OR bot_slug = ?",
      "source_event_id IN (SELECT 1 FROM source_events e WHERE e.attempt_state = 'pending')",
    ])
      expect(update("attempt_state = 'running'", where).errors, where).toContainEqual(
        expect.stringContaining('handled to running'),
      );
  });

  it('accepts guards that hold for every updated row', () => {
    for (const where of [
      "bot_slug = ? AND attempt_state IN ('pending', 'retryable')",
      "bot_slug = ? AND (attempt_state = 'pending' OR (? AND attempt_state IN ('retryable')))",
      "(? IS NULL OR bot_slug = ?) AND at BETWEEN ? AND ? AND attempt_state = 'pending'",
      "attempt_state = 'pending' RETURNING source_event_id",
      "((attempt_state = 'pending') OR (attempt_state = 'retryable'))",
    ])
      expect(update("attempt_state = 'running'", where).errors, where).toEqual([]);
    expect(update("attempt_state = 'handled'", 'bot_slug = ?').errors).toEqual([]);
  });

  it('checks every branch of a CASE', () => {
    const set = "attempt_state = CASE WHEN x = 1 THEN 'pending' ELSE 'needs-repair' END";
    expect(update(set, "attempt_state = 'running'").errors).toEqual([]);
    expect(update(set, "attempt_state = 'retryable'").errors).toEqual([
      expect.stringContaining('retryable to pending'),
    ]);
    const arms = (second) =>
      update(
        `attempt_state = CASE WHEN attempt_state IN ('pending') THEN 'running' ${second} ELSE attempt_state END`,
        'bot_slug = ?',
      ).errors;
    expect(arms('')).toEqual([]);
    expect(arms("WHEN attempt_state IN ('handled') THEN 'pending'")).toEqual([
      expect.stringContaining('handled to pending'),
    ]);
  });

  it('checks ELSE only for states that no earlier branch took', () => {
    const set = (guard) =>
      `attempt_state = CASE WHEN ${guard} THEN attempt_state ELSE 'running' END`;
    for (const guard of ["attempt_state = 'handled'", "((attempt_state = 'handled'))"])
      expect(update(set(guard), 'bot_slug = ?').errors, guard).toEqual([]);
    for (const guard of ["attempt_state = 'handled' AND ?", "attempt_state IN ('pending', ?)"])
      expect(update(set(guard), 'bot_slug = ?').errors, guard).toEqual([
        expect.stringContaining('handled to running'),
      ]);
  });

  it('refuses a new state it cannot read from the SQL', () => {
    expect(
      update("(attempt_state, last_error) = ('handled', NULL)", "attempt_state = 'pending'").errors,
    ).toEqual([expect.stringContaining('as a literal or a CASE of literals')]);
    for (const value of [
      '?',
      "CASE WHEN ? THEN 'handled' ELSE ? END",
      "CASE WHEN ? THEN 'handled' END",
    ])
      expect(update(`attempt_state = ${value}`, "attempt_state = 'running'").errors, value).toEqual(
        [expect.stringContaining('as a literal or a CASE of literals')],
      );
  });

  it('refuses an interpolated SET clause and accepts interpolated values', () => {
    for (const set of [
      '${assignments}',
      'last_error = ?, ${column} = ?',
      '${first}, a = 1',
      '(${column}) = (?)',
      '"${column}" = ?',
      "'${column}' = 'running'",
    ])
      expect(
        scanTransitions(
          'packages/core/src/a.ts',
          `db.prepare(\`UPDATE inbox_admissions SET ${set} WHERE bot_slug = ?\`);`,
          table,
        ).errors,
        set,
      ).toEqual([expect.stringContaining('as a literal or a CASE of literals')]);
    for (const set of [
      'last_error = COALESCE(?, ?), handled_at = ?',
      'last_error = IIF(?, (?) = ?, NULL)',
    ])
      expect(update(set, 'bot_slug = ?'), set).toEqual({ updates: 0, errors: [] });
  });

  it('reports states that do not exist', () => {
    expect(update("attempt_state = 'handled'", "attempt_state = 'runing'").errors).toEqual([
      expect.stringContaining('unknown attempt_state runing'),
    ]);
    expect(
      update(
        "attempt_state = 'handled'",
        "attempt_state = 'pending' OR attempt_state <> 'pending' OR attempt_state = 'runing'",
      ).errors,
    ).toEqual([expect.stringContaining('unknown attempt_state runing')]);
    expect(update("attempt_state = 'done'", "attempt_state = 'running'").errors).toEqual([
      expect.stringContaining('unknown attempt_state done'),
    ]);
  });

  it('reads past comments, quoted names and upserts', () => {
    const reopen = "SET attempt_state = 'running' WHERE attempt_state = 'handled'";
    for (const sql of [
      `UPDATE inbox_admissions -- WHERE (\n ${reopen}`,
      `UPDATE "inbox_admissions" ${reopen}`,
      `UPDATE INBOX_ADMISSIONS ${reopen}`,
      `UPDATE inbox_admissions SET last_error = ';', ${reopen.slice(4)}`,
      `UPDATE inbox_admissions SET last_error = 'CASE', attempt_state = 'running', a = 'END' WHERE attempt_state = 'handled'`,
      `UPDATE OR IGNORE main.inbox_admissions ${reopen}`,
      `INSERT INTO inbox_admissions (bot_slug) VALUES (?) ON CONFLICT DO UPDATE ${reopen}`,
    ])
      expect(scan(sql).errors, sql).toEqual([expect.stringContaining('handled to running')]);
  });
});
