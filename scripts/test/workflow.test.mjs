import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import * as plugin from '../../packages/deepseekbot/src/workflow.mjs';

const { apply } = plugin;

const ENGINE = '@deepseek-ai/dsh-workflow-ptc';
const TOOL = '@deepseek-ai/dsh-tool-workflow';
const REGISTRY = '@deepseek-ai/dsh-tool-registry-native';

function missing(name) {
  return Object.assign(new Error(`Cannot find package '${name}' imported from /host/index.js`), {
    code: 'ERR_MODULE_NOT_FOUND',
  });
}

function host(importNative) {
  return {
    loader: { import: vi.fn(importNative), unwrapExports: (exports) => exports.default ?? exports },
    plugin: vi.fn(),
  };
}

it('registers the native workflow tool exactly where the Host ships it', async () => {
  const dsh = createRequire(
    realpathSync(new URL('../../node_modules/@deepseek-ai/dsh/package.json', import.meta.url)),
  );
  const web = createRequire(dsh.resolve('@deepseek-ai/dsh-web-app/package.json'));
  const load = (require, name) => import(pathToFileURL(require.resolve(name)).href);
  const tools = createRequire(web.resolve('@deepseek-ai/dsh-tools'));
  const { Context } = await load(tools, '@deepseek-ai/cordis');
  const { default: Loader } = await load(dsh, '@deepseek-ai/cordis-plugin-loader');
  const { default: SystemPrompt } = await load(tools, '@deepseek-ai/dsh-system-prompt');
  const { default: Tools } = await load(web, '@deepseek-ai/dsh-tools');
  const shipped = (name) => {
    try {
      return Boolean(web.resolve(name));
    } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') return false;
      throw error;
    }
  };
  const mounts = async (baseUrl) => {
    const ctx = new Context();
    ctx.baseUrl = baseUrl;
    try {
      ctx.provide('sessionProjections', { register: () => () => undefined });
      await ctx.plugin(Loader);
      await ctx.plugin(SystemPrompt, { personaPrefix: '' });
      await ctx.plugin(Tools);
      if (shipped(REGISTRY)) await ctx.plugin(ctx.loader.unwrapExports(await load(web, REGISTRY)));
      ctx.provide('ptcRuntime', { language: 'typescript' });
      for (const service of ['subagents', 'sandboxPolicy', 'workingDirectory', 'jobs'])
        ctx.provide(service, {});
      await ctx.plugin(plugin);
      return ctx.tools.get('workflow') !== undefined;
    } finally {
      await ctx.fiber.dispose();
    }
  };

  await expect(
    mounts(pathToFileURL(web.resolve('@deepseek-ai/dsh-web-app/package.json')).href),
  ).resolves.toBe(shipped(ENGINE) && shipped(TOOL));
  await expect(mounts('file:///nowhere/package.json')).resolves.toBe(false);
});

it('mounts the workflow engine before its tool where the Host ships both', async () => {
  const ctx = host(async (name) => name);
  await apply(ctx);
  expect(ctx.plugin.mock.calls).toEqual([[ENGINE, { provider: 'spawn' }], [TOOL]]);
});

it.each([[[ENGINE, TOOL]], [[ENGINE]], [[TOOL]]])(
  'leaves the preset loadable where the Host lacks %s',
  async (absent) => {
    const ctx = host(async (name) => {
      if (absent.includes(name)) throw missing(name);
      return name;
    });
    await apply(ctx);
    expect(ctx.plugin).not.toHaveBeenCalled();
  },
);

it.each([
  new Error('dependency failed'),
  missing('@deepseek-ai/dsh-ptc-runtime'),
  Object.assign(new Error(`Package subpath './x' in ${ENGINE}`), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  }),
])('preserves unrelated import failures: %s', async (failure) => {
  const ctx = host(async () => {
    throw failure;
  });
  await expect(apply(ctx)).rejects.toBe(failure);
});
