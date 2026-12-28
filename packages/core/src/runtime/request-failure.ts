import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { LlmFailure } from '@deepseek-ai/dsh-llm';

import { onHostWaterfall } from './native-agent-compat.js';

export type RequestFailureAction = { kind: 'retry' } | undefined;

export interface FailedRequest {
  readonly agent: Agent;
  readonly turn: number;
  readonly step: number;
  readonly provider: string;
  readonly failure: LlmFailure;
  readonly retryPolicy: { readonly mode: string } | undefined;
  readonly signal: AbortSignal;
}

interface FinishedRequest extends Omit<FailedRequest, 'provider' | 'failure'> {
  readonly config: { readonly provider: string };
  readonly reason: { readonly kind: string; readonly failure?: LlmFailure };
}

type Next = () => Promise<RequestFailureAction>;
type Listener<Payload> = (payload: Payload, next: Next) => Promise<RequestFailureAction>;

export function onRequestFailure(
  ctx: Context,
  listener: Listener<FailedRequest>,
  options: { prepend?: boolean } = {},
): void {
  const finished: Listener<FinishedRequest> = (payload, next) => {
    const { config, reason, ...request } = payload;
    if ((reason.kind !== 'error' && reason.kind !== 'aborted') || reason.failure === undefined)
      return next();
    return listener({ ...request, provider: config.provider, failure: reason.failure }, next);
  };
  onHostWaterfall(ctx, 'agent/request-error', listener, { global: true, ...options });
  onHostWaterfall(ctx, 'agent/request-finish', finished, { global: true, ...options });
}
