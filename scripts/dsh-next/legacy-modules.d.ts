declare module '@deepseek-ai/dsh-tool-executor-native' {
  import type { Context } from '@deepseek-ai/cordis';
  import type { ToolBatchInput, ToolBatchResult, ToolDefinition } from '@deepseek-ai/dsh-tools';

  export class NativeToolExecutor {
    constructor(ctx: Context);
    describe(tools: readonly ToolDefinition[]): {
      schemas: readonly unknown[];
      knownNames: readonly string[];
    };
    execute(input: ToolBatchInput): Promise<ToolBatchResult>;
  }
}
