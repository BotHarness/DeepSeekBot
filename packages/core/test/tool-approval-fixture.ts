import { vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ChannelMessage, ChannelRecord } from '../src/channels/channel.js';
import type { ChannelStore } from '../src/channels/store.js';
import type { SessionOwnership } from '../src/sessions/ownership.js';
import { ChannelToolApproval } from '../src/workspaces/tool-approval.js';

export const botSlug = 'ada';
export const sessionId = 'botharness-assignment-test';
export const channelId = 'dm-ada';

export function fixture(
  attention?: {
    changed(slug: string, count: number): void;
    warn(message: string): void;
  },
  ownedSessionId = sessionId,
  rootRole: 'orchestrator' | 'assignment' = 'assignment',
) {
  const messages: ChannelMessage[] = [];
  const channel = { id: channelId, type: 'dm', botSlug } as ChannelRecord;
  const channels = {
    get: vi.fn((id: string) => (id === channelId ? channel : undefined)),
    appendMessage: vi.fn(async (_human: unknown, id: string, message: ChannelMessage) => {
      if (id !== channelId) return undefined;
      messages.push(message);
      return message;
    }),
  } as unknown as ChannelStore;
  const ownership = {
    resolve: vi.fn((id: string) =>
      id === ownedSessionId ? { sessionId: ownedSessionId, botSlug, rootRole } : undefined,
    ),
  } as unknown as SessionOwnership;
  const agent = { session: { id: ownedSessionId, header: { cwd: '/tmp/project' } } } as Agent;
  const broker = new ChannelToolApproval(channels, ownership, undefined, undefined, attention);
  const execution = (signal?: AbortSignal, callId = 'call-1'): ToolExecution =>
    ({
      agent,
      name: 'bash',
      callId,
      arguments: { command: 'pwd && ls' },
      token: Symbol('call'),
      signal,
    }) as ToolExecution;
  return { broker, channels, ownership, messages, agent, execution };
}
