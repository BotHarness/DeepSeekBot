import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

const locked = vi.hoisted(() => new Set<string>());
const unreadable = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const refuse = (path: unknown): void => {
    if (locked.has(String(path)))
      throw Object.assign(new Error(`EBUSY: resource busy or locked, ${String(path)}`), {
        code: 'EBUSY',
      });
  };
  const deny = (path: string): void => {
    if (unreadable.has(path))
      throw Object.assign(new Error(`EACCES: permission denied, ${path}`), { code: 'EACCES' });
  };
  return {
    ...fs,
    readdirSync: (path: string) => {
      deny(path);
      return fs.readdirSync(path);
    },
    lstatSync: (path: string) => {
      deny(dirname(path));
      return fs.lstatSync(path);
    },
    rmSync: (path: string, options?: import('node:fs').RmOptions) => {
      for (const held of locked) if (held.startsWith(path)) refuse(held);
      fs.rmSync(path, options);
    },
  };
});

import {
  applyPendingDataReset,
  createDataReset,
  DATA_RESET_MARKER,
  type DataReset,
} from '../src/data-reset/reset.js';

const roots: string[] = [];
afterEach(() => {
  locked.clear();
  unreadable.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const FILES = ['database', 'attachment', 'im', 'driver', 'log'] as const;
type File = (typeof FILES)[number];

class Machine {
  readonly root = mkdtempSync(join(tmpdir(), 'data-reset-operations-'));
  readonly home = join(this.root, 'home');
  readonly dshHome = join(this.home, '.dsh');
  readonly paths: Record<File, string> = {
    database: join(this.dshHome, 'botharness', 'botharness.db'),
    attachment: join(this.dshHome, 'botharness', 'attachments', 'a.png'),
    im: join(this.dshHome, 'integrations', 'dsh-feishu', 'config.json'),
    driver: join(this.home, '.botharness', 'cua-driver', 'driver.exe'),
    log: join(this.dshHome, 'botharness', 'a-logs.db'),
  };
  private revision = 0;
  private readonly accepted = new Map<File, string>();
  private readonly current = new Map<File, string>();
  private host: { reset: DataReset; exits: (() => void)[]; writable: boolean } | undefined;

  constructor() {
    roots.push(this.root);
    mkdirSync(this.dshHome, { recursive: true });
    this.start();
    this.save();
  }

  get running(): boolean {
    return this.host !== undefined;
  }

  get writable(): boolean {
    return this.host?.writable === true;
  }

  get pending(): boolean {
    return existsSync(join(this.dshHome, DATA_RESET_MARKER));
  }

  read(file: File): string | undefined {
    return existsSync(this.paths[file]) ? readFileSync(this.paths[file], 'utf8') : undefined;
  }

  start(): void {
    if (this.host) return;
    const pending = this.pending;
    applyPendingDataReset({ dshHome: this.dshHome, home: this.home });
    const host = { exits: [] as (() => void)[], writable: true } as NonNullable<Machine['host']>;
    host.reset = createDataReset({
      dshHome: this.dshHome,
      home: this.home,
      bots: () => ({ count: 1, chosenMemoryDirs: [] }),
      restarter: () => undefined,
      stopWriting: () => {
        host.writable = false;
      },
      onExit: (listener) => host.exits.push(listener),
    });
    host.reset.stopWhilePending();
    this.host = host;
    this.check();
    if (pending)
      for (const file of FILES) {
        if (!locked.has(this.paths[file])) expect(this.read(file), file).toBeUndefined();
      }
  }

  save(): void {
    if (!this.writable) return;
    this.revision += 1;
    for (const file of FILES) {
      const text = `${file} ${String(this.revision)}`;
      mkdirSync(dirname(this.paths[file]), { recursive: true });
      writeFileSync(this.paths[file], text);
      this.current.set(file, text);
      this.accepted.delete(file);
    }
  }

  accept(): void {
    if (!this.host || !this.writable) return;
    this.host.reset.confirm(this.host.reset.preview().token);
    expect(this.writable).toBe(false);
    for (const [file, text] of this.current) this.accepted.set(file, text);
    this.current.clear();
  }

  quit(clean: boolean): void {
    if (clean) for (const exit of this.host?.exits ?? []) exit();
    this.host = undefined;
    this.check();
  }

  toggle(file: File): void {
    const path = this.paths[file];
    if (!locked.delete(path)) locked.add(path);
  }

  check(): void {
    for (const [file, text] of this.current) expect(this.read(file), `new ${file}`).toBe(text);
    const old = this.accepted.get('database');
    if (old !== undefined && this.read('database') === old) {
      expect(this.pending).toBe(true);
      expect(this.writable).toBe(false);
    }
  }
}

describe('clearing all data', () => {
  it('does not clear the data made after a reset when one file could not be deleted', () => {
    const machine = new Machine();
    locked.add(machine.paths.driver);
    machine.accept();
    machine.quit(true);
    machine.start();
    expect(machine.pending).toBe(false);
    machine.save();
    const saved = machine.read('database');
    machine.quit(true);
    machine.start();
    expect(machine.read('database')).toBe(saved);
  });

  it('stays stopped while the old database is locked, then finishes', () => {
    const machine = new Machine();
    locked.add(machine.paths.database);
    machine.accept();
    machine.quit(true);
    machine.start();
    expect(machine.pending).toBe(true);
    expect(machine.writable).toBe(false);
    expect(machine.read('attachment')).toBeUndefined();
    locked.clear();
    machine.quit(false);
    machine.start();
    expect(machine.pending).toBe(false);
    expect(machine.writable).toBe(true);
    expect(machine.read('database')).toBeUndefined();
  });

  it('stays pending when it cannot tell whether the old database is gone', () => {
    const machine = new Machine();
    machine.accept();
    machine.quit(false);
    unreadable.add(dirname(machine.paths.database));
    applyPendingDataReset({ dshHome: machine.dshHome, home: machine.home });
    expect(machine.pending).toBe(true);
    unreadable.clear();
    machine.start();
    expect(machine.pending).toBe(false);
    expect(machine.read('database')).toBeUndefined();
  });

  it('keeps new data through any order of saving, clearing, locking, quitting and starting', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constant({ type: 'save' as const }),
            fc.constant({ type: 'accept' as const }),
            fc.constant({ type: 'start' as const }),
            fc.record({ type: fc.constant('quit' as const), clean: fc.boolean() }),
            fc.record({ type: fc.constant('lock' as const), file: fc.constantFrom(...FILES) }),
          ),
          { maxLength: 40 },
        ),
        (steps) => {
          locked.clear();
          const machine = new Machine();
          for (const step of steps) {
            if (step.type === 'save') machine.save();
            else if (step.type === 'accept') machine.accept();
            else if (step.type === 'start') machine.start();
            else if (step.type === 'quit') machine.quit(step.clean);
            else machine.toggle(step.file);
            machine.check();
          }
        },
      ),
      { numRuns: Number(process.env['DATA_RESET_OPERATIONS_RUNS'] ?? 300) },
    );
  });
});
