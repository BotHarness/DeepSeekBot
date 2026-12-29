export const name = 'botharness-workflow';
export const inject = ['loader'];

const ENGINE = '@deepseek-ai/dsh-workflow-ptc';
const TOOL = '@deepseek-ai/dsh-tool-workflow';

async function importNative(ctx, packageName) {
  try {
    return await ctx.loader.import(packageName);
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes(`'${packageName}'`))
      return undefined;
    throw error;
  }
}

export async function apply(ctx) {
  const engine = await importNative(ctx, ENGINE);
  const tool = await importNative(ctx, TOOL);
  if (engine === undefined || tool === undefined) return;
  await ctx.plugin(ctx.loader.unwrapExports(engine), { provider: 'spawn' });
  await ctx.plugin(ctx.loader.unwrapExports(tool));
}
