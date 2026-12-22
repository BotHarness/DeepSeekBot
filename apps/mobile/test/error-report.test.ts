import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios', Version: '27.2' } }));

import { createErrorReports, errorReportText, recordFatalErrors } from '../src/host/error-report';

const device = () => ({ version: '1.8.0', build: '18', platform: 'ios', osVersion: '27.2' });

function memory(initial?: string) {
  let text = initial;
  return {
    read: () => text,
    write: (next: string) => {
      text = next;
    },
  };
}

describe('error reports', () => {
  it('keeps a fatal error for the next launch before the app closes', () => {
    const file = memory();
    const order: string[] = [];
    let handler = (_error: unknown, _fatal?: boolean) => {
      order.push(file.read() === undefined ? 'closed-without-report' : 'closed-with-report');
    };
    const reports = createErrorReports(file, device);
    recordFatalErrors(
      {
        getGlobalHandler: () => handler,
        setGlobalHandler: (next) => {
          handler = next;
        },
      },
      (error) => reports.record('closed', error),
    );

    handler(new TypeError('undefined is not a function'), true);

    expect(order).toEqual(['closed-with-report']);
    const text = errorReportText(createErrorReports(file, device).latest()!);
    expect(text).toContain('Detail: TypeError: undefined is not a function');
    expect(text).toContain('App: 1.8.0 (18)');
    expect(text).toContain('Device: ios 27.2');
    expect(text).toContain('Stack:');
  });

  it('passes a non-fatal error on without saving it', () => {
    const file = memory();
    const previous = vi.fn();
    let handler: (error: unknown, fatal?: boolean) => void = previous;
    const reports = createErrorReports(file, device);
    recordFatalErrors(
      {
        getGlobalHandler: () => handler,
        setGlobalHandler: (next) => {
          handler = next;
        },
      },
      (error) => reports.record('closed', error),
    );
    const error = new Error('soft');
    handler(error, false);
    expect(previous).toHaveBeenCalledWith(error, false);
    expect(file.read()).toBeUndefined();
  });

  it('still reaches the original handler when saving fails', () => {
    const previous = vi.fn();
    let handler: (error: unknown, fatal?: boolean) => void = previous;
    const reports = createErrorReports(
      {
        read: () => undefined,
        write: () => {
          throw new Error('disk full');
        },
      },
      device,
    );
    recordFatalErrors(
      {
        getGlobalHandler: () => handler,
        setGlobalHandler: (next) => {
          handler = next;
        },
      },
      (error) => reports.record('closed', error),
    );
    handler(new Error('boom'), true);
    expect(previous).toHaveBeenCalledOnce();
  });

  it('removes links and limits the message length', () => {
    const file = memory();
    const reports = createErrorReports(file, device);
    reports.record('screen', new Error(`https://host.example/a?token=secret ${'x'.repeat(2000)}`));
    const report = reports.latest()!;
    expect(JSON.stringify(report)).not.toContain('secret');
    expect(report.message.length).toBeLessThan(600);
  });

  it.each(['not json', 'null', '{}', '{"kind":"closed","at":"never","message":"x"}'])(
    'ignores an unreadable saved report: %s',
    (text) => {
      expect(createErrorReports(memory(text), device).latest()).toBeUndefined();
    },
  );
});
