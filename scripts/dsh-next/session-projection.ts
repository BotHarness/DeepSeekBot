import type { Context } from '@deepseek-ai/cordis';
import { SessionProjectionRegistry as HostSessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection';

import { ensureSessionData } from './session-data.js';

export * from '@deepseek-ai/dsh-session-projection';

export class SessionProjectionRegistry extends HostSessionProjectionRegistry {
  constructor(ctx: Context) {
    ensureSessionData(ctx);
    super(ctx);
  }
}
export default SessionProjectionRegistry;
