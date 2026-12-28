import type { Session } from '@deepseek-ai/dsh-session';
import {
  appendDelegatedPolicyOverrides as append,
  type captureDelegatedPolicyOverrides,
} from '@deepseek-ai/dsh-subagent';

export * from '@deepseek-ai/dsh-subagent';

export function appendDelegatedPolicyOverrides(
  child: Session,
  overrides: ReturnType<typeof captureDelegatedPolicyOverrides>,
): void {
  append({ get: () => undefined } as never, child, overrides);
}
