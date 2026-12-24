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

  const exception = (at: number, reason = 'WebSocketModule.connect raised an exception: bad') =>
    JSON.stringify({
      at,
      name: 'NSInvalidArgumentException',
      reason,
      stack: '0 CoreFoundation __exceptionPreprocess',
      version: '1.8.0',
      build: '19',
      osVersion: '27.3.0',
    });

  it('shows a native exception from the last run with its module and build', () => {
    const at = Date.parse('2026-12-24T02:12:32.000Z');
    const report = createErrorReports(memory(), device, () => exception(at)).latest()!;
    const shown = errorReportText(report);
    expect(shown).toContain(
      'NSInvalidArgumentException: WebSocketModule.connect raised an exception: bad',
    );
    expect(shown).toContain('App: 1.8.0 (19)');
    expect(shown).toContain('Device: ios 27.3.0');
    expect(shown).toContain('__exceptionPreprocess');
  });

  it('keeps the JavaScript report when the native exception is the same crash', () => {
    const file = memory();
    createErrorReports(file, device).record('closed', new TypeError('real cause'));
    const report = createErrorReports(file, device, () => exception(Date.now() + 200)).latest()!;
    expect(report.message).toBe('TypeError: real cause');
  });

  it.each([
    ['later native crash', 60_000, 'NSInvalidArgumentException'],
    ['older native crash', -60_000, 'TypeError'],
  ])('shows the newest error: %s', (_name, offset, expected) => {
    const file = memory();
    createErrorReports(file, device).record('closed', new TypeError('earlier'));
    const report = createErrorReports(file, device, () => exception(Date.now() + offset)).latest()!;
    expect(report.message).toContain(expected);
  });

  it('removes links from a native reason and ignores a damaged file', () => {
    const linked = createErrorReports(memory(), device, () =>
      exception(Date.now(), 'Invalid wss://host.example/a?token=secret'),
    );
    expect(JSON.stringify(linked.latest())).not.toContain('secret');
    expect(createErrorReports(memory(), device, () => 'not json').latest()).toBeUndefined();
  });
});
