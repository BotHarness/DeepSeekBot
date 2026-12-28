import { expect, it, vi } from 'vitest';
import { apply } from '../../packages/deepseekbot/src/workflow.mjs';

const ENGINE = '@deepseek-ai/dsh-workflow-ptc';
const TOOL = '@deepseek-ai/dsh-tool-workflow';

function missing(name) {
  return Object.assign(new Error(`Cannot find package '${name}' imported from /host/index.js`), {
    code: 'ERR_MODULE_NOT_FOUND',
  });
}

function host(importNative) {
  return { loader: { import: vi.fn(importNative) }, plugin: vi.fn() };
}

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
