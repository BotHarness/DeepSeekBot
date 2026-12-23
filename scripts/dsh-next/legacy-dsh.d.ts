import type { CSSProperties, RefObject } from 'react';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ScopeKey } from '@deepseek-ai/dsh-scope';
import type {
  Session,
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionLogOffset,
  SessionSeedEventState,
} from '@deepseek-ai/dsh-session';
import type {
  ProjectionKeySelection,
  ProjectionSnapshot,
} from '@deepseek-ai/dsh-session-projection';
import type { ToolBatchInput, ToolBatchResult, ToolDefinition } from '@deepseek-ai/dsh-tools';

declare module '@deepseek-ai/cordis' {
  interface Context {
    readonly root: Context;
  }
}

declare module '@deepseek-ai/dsh-client-ui-primitives' {
  export function useAnchoredPosition(options: {
    open: boolean;
    anchorRef: RefObject<HTMLElement | null>;
    panelRef: RefObject<HTMLElement | null>;
    gap: number;
    margin: number;
  }): CSSProperties | null;
}

declare module '@deepseek-ai/dsh-tools' {
  interface ResolvedToolSet {
    view(scope: ScopeKey | undefined): ReadonlyMap<string, ToolDefinition>;
    dispose(): void;
  }
  interface ToolExecution {
    readonly toolSet?: ResolvedToolSet;
  }
  interface ToolBatchInput {
    toolSet?: ResolvedToolSet;
  }
  interface ToolsService {
    setExecutor(executor: {
      describe(tools: readonly ToolDefinition[]): {
        schemas: readonly unknown[];
        knownNames: readonly string[];
      };
      execute(input: ToolBatchInput): Promise<ToolBatchResult>;
    }): () => void;
    resolve(input: {
      agent?: Agent;
      modelSelection?: unknown;
      signal?: AbortSignal;
    }): Promise<ResolvedToolSet>;
    register(tool: ToolDefinition, options: { when: () => boolean }): () => void;
  }
}

declare module '@deepseek-ai/dsh-session' {
  interface PrepareSessionOptions {
    readonly seed?: readonly SessionEvent[];
    readonly meta?: SessionHeaderMeta | SessionHeader;
    readonly inheritedEventCount?: SessionLogOffset;
    readonly eventState?: SessionSeedEventState;
  }
}

declare module '@deepseek-ai/dsh-session-projection' {
  interface SessionProjectionRegistry {
    cachedSnapshot?(
      session: Session,
      keys?: ProjectionKeySelection,
    ): ProjectionSnapshot | undefined;
  }
}

declare module '@deepseek-ai/dsh-agent-loop' {
  interface AgentLoop {
    releaseIdleAgent?(agent: Agent): Promise<boolean>;
  }
}
