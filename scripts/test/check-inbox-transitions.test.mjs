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
    expect(update("attempt_state = 'running'", "attempt_state <> 'needs-repair'").errors).toEqual([
      expect.stringContaining('handled to running'),
    ]);
  });

  it('requires the WHERE clause to name the states it leaves', () => {
    const message = expect.stringContaining('WHERE must name');
    expect(update("attempt_state = 'handled'", 'bot_slug = ?').errors).toEqual([message]);
    expect(
      update(
        "attempt_state = 'handled'",
        "source_event_id IN (SELECT 1 FROM source_events e WHERE e.attempt_state = 'pending')",
      ).errors,
    ).toEqual([message]);
  });

  it('reads both sides of a CASE', () => {
    const set = "attempt_state = CASE WHEN x = 1 THEN 'pending' ELSE 'needs-repair' END";
    expect(update(set, "attempt_state = 'running'").errors).toEqual([]);
    expect(update(set, "attempt_state = 'retryable'").errors).toEqual([
      expect.stringContaining('retryable to pending'),
    ]);
    expect(
      update(
        "attempt_state = CASE WHEN attempt_state IN ('running') THEN 'handled' ELSE attempt_state END",
        'bot_slug = ?',
      ).errors,
    ).toEqual([]);
  });

  it('refuses a new state it cannot read from the SQL', () => {
    expect(update('attempt_state = ?', "attempt_state = 'running'").errors).toEqual([
      expect.stringContaining('as a literal or a CASE of literals'),
    ]);
    expect(
      update(
        "attempt_state = CASE ? WHEN 'pending' THEN 'pending' ELSE 'handled' END",
        "attempt_state = 'needs-repair'",
      ).errors,
    ).toEqual([expect.stringContaining('needs-repair to pending')]);
  });
});
