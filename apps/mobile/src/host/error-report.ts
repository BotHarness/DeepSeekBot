import { readFailureReport } from './failure-report';

export type ErrorReportKind = 'closed' | 'screen' | 'app';

export interface ErrorReport {
  kind: ErrorReportKind;
  at: string;
  message: string;
  stack: string;
  componentStack: string;
  version: string | null;
  build: string | null;
  platform: string;
  osVersion: string;
}

export interface ErrorReportDevice {
  version: string | null;
  build: string | null;
  platform: string;
  osVersion: string;
}

export interface ErrorReportFile {
  read(): string | undefined;
  write(text: string): void;
}

type FatalHandler = (error: unknown, isFatal?: boolean) => void;

export interface GlobalErrorHandler {
  getGlobalHandler(): FatalHandler;
  setGlobalHandler(handler: FatalHandler): void;
}

const MESSAGE_LIMIT = 500;
const STACK_LIMIT = 6000;
const SAME_CRASH_MS = 10_000;
const TITLES: Record<ErrorReportKind, string> = {
  closed: 'The app closed after an error',
  screen: 'A page stopped working',
  app: 'The app stopped working',
};

function clean(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\b(?:https?|wss?):\/\/[^\s)]+/giu, '<url>').slice(0, limit);
}

function property(error: unknown, key: string): unknown {
  return typeof error === 'object' && error !== null
    ? (error as Record<string, unknown>)[key]
    : undefined;
}

export function describeError(
  kind: ErrorReportKind,
  error: unknown,
  device: ErrorReportDevice,
  at: Date = new Date(),
): ErrorReport {
  const name = property(error, 'name');
  const message = typeof error === 'string' ? error : property(error, 'message');
  const label = typeof name === 'string' && name !== '' ? name : 'Error';
  const detail = clean(message, MESSAGE_LIMIT);
  return {
    kind,
    at: at.toISOString(),
    message: detail === '' ? label : `${label}: ${detail}`,
    stack: clean(property(error, 'stack'), STACK_LIMIT),
    componentStack: clean(property(error, 'componentStack'), STACK_LIMIT),
    version: device.version,
    build: device.build,
    platform: device.platform,
    osVersion: device.osVersion,
  };
}

export function errorReportText(report: ErrorReport): string {
  return [
    readFailureReport(TITLES[report.kind], report.message, report, new Date(report.at)),
    report.stack === '' ? undefined : `Stack:\n${report.stack}`,
    report.componentStack === '' ? undefined : `Components:\n${report.componentStack.trim()}`,
  ]
    .filter((part) => part !== undefined)
    .join('\n\n');
}

function parseReport(text: string | undefined): ErrorReport | undefined {
  if (text === undefined) return undefined;
  const value = JSON.parse(text) as Partial<ErrorReport> | null;
  if (value === null || typeof value !== 'object') return undefined;
  const { kind, at, message, stack, componentStack, version, build, platform, osVersion } = value;
  if (kind !== 'closed' && kind !== 'screen' && kind !== 'app') return undefined;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return undefined;
  if (typeof message !== 'string') return undefined;
  return {
    kind,
    at,
    message,
    stack: typeof stack === 'string' ? stack : '',
    componentStack: typeof componentStack === 'string' ? componentStack : '',
    version: typeof version === 'string' ? version : null,
    build: typeof build === 'string' ? build : null,
    platform: typeof platform === 'string' ? platform : 'unknown',
    osVersion: typeof osVersion === 'string' ? osVersion : '',
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function parseException(
  saved: string | undefined,
  device: ErrorReportDevice,
): ErrorReport | undefined {
  if (saved === undefined) return undefined;
  const value = JSON.parse(saved) as Record<string, unknown> | null;
  if (value === null || typeof value !== 'object') return undefined;
  const { at, name, reason, stack, version, build, osVersion } = value;
  if (typeof at !== 'number' || Number.isNaN(new Date(at).getTime())) return undefined;
  if (typeof name !== 'string' || typeof reason !== 'string') return undefined;
  return describeError(
    'closed',
    { name, message: reason, stack },
    {
      version: text(version),
      build: text(build),
      platform: device.platform,
      osVersion: text(osVersion) ?? device.osVersion,
    },
    new Date(at),
  );
}

function lastReport(
  saved: ErrorReport | undefined,
  exception: ErrorReport | undefined,
): ErrorReport | undefined {
  if (saved === undefined || exception === undefined) return saved ?? exception;
  const later = Date.parse(exception.at) - Date.parse(saved.at);
  if (later <= 0) return saved;
  return saved.kind === 'closed' && later <= SAME_CRASH_MS ? saved : exception;
}

function attempt<T>(read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function createErrorReports(
  file: ErrorReportFile,
  device: () => ErrorReportDevice,
  readException: () => string | undefined = () => undefined,
) {
  const listeners = new Set<() => void>();
  let latest: ErrorReport | undefined;
  let loaded = false;
  return {
    record(kind: ErrorReportKind, error: unknown): void {
      try {
        latest = describeError(kind, error, device());
        loaded = true;
        file.write(JSON.stringify(latest));
      } catch {}
      for (const listener of listeners) listener();
    },
    latest(): ErrorReport | undefined {
      if (!loaded) {
        loaded = true;
        latest = lastReport(
          attempt(() => parseReport(file.read())),
          attempt(() => parseException(readException(), device())),
        );
      }
      return latest;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function recordFatalErrors(
  handler: GlobalErrorHandler,
  record: (error: unknown) => void,
): void {
  const previous = handler.getGlobalHandler();
  handler.setGlobalHandler((error, isFatal) => {
    if (isFatal === true) {
      try {
        record(error);
      } catch {}
    }
    previous(error, isFatal);
  });
}
