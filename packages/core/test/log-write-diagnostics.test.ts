import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { logWriteDiagnostics, openLogDatabase } from '../src/logs/log-db.js';

afterEach(() => vi.unstubAllEnvs());

it('measures actual synchronous write and retention work only when opted in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'call-log-diagnostic-'));
  const db = openLogDatabase({ dir, maxRows: 1 });
  try {
    const entry = {
      plugin: 'voice',
      owner: 'profile-shared' as const,
      kind: 'probe',
      detail: 'synthetic',
    };
    vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', '0');
    const before = logWriteDiagnostics();
    db.write(entry);
    expect(logWriteDiagnostics()).toEqual(before);
    vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', '1');
    db.write(entry);
    db.writeMany([entry, entry]);
    const after = logWriteDiagnostics();
    expect(after.count - before.count).toBe(2);
    expect(after.ms).toBeGreaterThan(before.ms);
    expect(after.pruneMs).toBeGreaterThan(before.pruneMs);
    expect(after.ms - before.ms).toBeGreaterThanOrEqual(after.pruneMs - before.pruneMs);
    expect(db.query()).toHaveLength(1);
    const failedBefore = logWriteDiagnostics();
    expect(() => db.write({ ...entry, payload: 'not-json' })).toThrow();
    expect(logWriteDiagnostics().count - failedBefore.count).toBe(2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
