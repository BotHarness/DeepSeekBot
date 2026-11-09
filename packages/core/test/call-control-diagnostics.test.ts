import { afterEach, expect, it, vi } from 'vitest';
import {
  callControlTrace,
  recordCallControlDiagnostic,
  flushCallControlDiagnostics,
} from '../src/voice/call-diagnostics.js';

afterEach(() => vi.unstubAllEnvs());

it('keeps control diagnostics opt-in and omits arbitrary request fields', async () => {
  const write = vi.fn();
  const command = {
    kind: 'heartbeat',
    callId: 'call-0123456789abcdef',
    token: 'PRIVATE',
    text: 'PRIVATE',
  };
  vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', '0');
  callControlTrace(command, 100, write)('receive');
  expect(write).not.toHaveBeenCalled();
  vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', '1');
  callControlTrace(command, 100, write)('receive');
  expect(write).not.toHaveBeenCalled();
  flushCallControlDiagnostics(command.callId);
  await new Promise<void>((done) => setImmediate(done));
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0]?.[0]).toContain('call=call-0123456789abcdef');
  expect(write.mock.calls[0]?.[0]).not.toContain('PRIVATE');
  callControlTrace({ ...command, callId: 'PRIVATE' }, 100, write)('receive');
  expect(write).toHaveBeenCalledOnce();
});

it('retains the final window and terminal event without synchronous logging during the call', async () => {
  vi.stubEnv('BOTHARNESS_CALL_DIAGNOSTICS', '1');
  const write = vi.fn();
  for (let index = 0; index < 1000; index++)
    recordCallControlDiagnostic('call-0123456789abcdef', 'owner', { index }, write);
  recordCallControlDiagnostic('call-0123456789abcdef', 'owner', { stage: 'end' }, write);
  expect(write).not.toHaveBeenCalled();
  flushCallControlDiagnostics('call-0123456789abcdef');
  await new Promise<void>((done) => setImmediate(done));
  expect(write).toHaveBeenCalledTimes(32);
  const output = write.mock.calls.map(([row]) => row).join('');
  expect(output).toContain('"index":489');
  expect(output).not.toContain('"index":488');
  expect(output).toContain('"stage":"end"');
});
