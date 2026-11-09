type Fields = Record<string, string | number>;
const pending = new Map<
  string,
  { call: string; rows: Fields[]; write: (message: string) => void }
>();

export function recordCallControlDiagnostic(
  call: string,
  source: string,
  fields: Fields,
  write: (message: string) => void,
): void {
  if (process.env['BOTHARNESS_CALL_DIAGNOSTICS'] !== '1') return;
  const key = `${source}:${call}`;
  let buffer = pending.get(key);
  if (buffer === undefined) {
    if (pending.size >= 16) pending.delete(pending.keys().next().value!);
    buffer = { call, rows: [], write };
    pending.set(key, buffer);
  }
  buffer.rows.push({ source, ...fields });
  if (buffer.rows.length > 512) buffer.rows.shift();
}

export function flushCallControlDiagnostics(call: string): void {
  for (const [key, buffer] of pending) {
    if (buffer.call !== call) continue;
    pending.delete(key);
    let offset = 0;
    const flush = () => {
      const limit = Math.min(offset + 16, buffer.rows.length);
      for (; offset < limit; offset += 1) {
        try {
          buffer.write(
            `call-control-diagnostic call=${call} rows=${JSON.stringify(buffer.rows.slice(offset, offset + 1))}`,
          );
        } catch {}
      }
      if (offset < buffer.rows.length) setImmediate(flush);
    };
    setImmediate(flush);
  }
}

export function callControlTrace(
  command: unknown,
  receivedAt: number,
  write: ((message: string) => void) | undefined,
): (stage: string) => void {
  if (process.env['BOTHARNESS_CALL_DIAGNOSTICS'] !== '1' || write === undefined) return () => {};
  if (typeof command !== 'object' || command === null) return () => {};
  const input = command as Record<string, unknown>;
  if (input['kind'] !== 'heartbeat') return () => {};
  const id = input['callId'];
  if (typeof id !== 'string' || !/^call-[a-f0-9]{16}$/u.test(id)) return () => {};
  return (stage) => {
    const at = Date.now();
    recordCallControlDiagnostic(
      id,
      'gateway',
      { stage, at, receivedAt, elapsedMs: at - receivedAt },
      write,
    );
    if (stage.endsWith('cancel') || stage.endsWith('exception')) flushCallControlDiagnostics(id);
  };
}
