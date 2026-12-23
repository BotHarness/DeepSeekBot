import type { Context } from '@deepseek-ai/cordis';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import { ToolRuntime as HostToolRuntime, type ToolRegistry } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';

export * from '@deepseek-ai/dsh-tools';

export class ToolRuntime extends HostToolRuntime {
  fallbackRoot: (() => void) | undefined;

  constructor(ctx: Context) {
    super(ctx);
    this.fallbackRoot = super.setRoot(new NativeToolRegistry());
  }

  override setRoot(registry: ToolRegistry): () => void {
    if (scopeOf(this.ctx) === undefined) {
      this.fallbackRoot?.();
      this.fallbackRoot = undefined;
    }
    return super.setRoot(registry);
  }
}
export default ToolRuntime;
