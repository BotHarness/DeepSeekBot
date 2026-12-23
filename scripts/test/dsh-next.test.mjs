import { expect, it } from 'vitest';

import {
  assertNodeSupported,
  nextDsh,
  nextManifest,
  nextWorkspace,
  parseArgs,
} from '../dsh-next.mjs';
import { productDsh } from '../product-artifacts.mjs';

it('moves every product DSH dependency to the next version and leaves the rest', () => {
  expect(
    nextManifest({
      name: 'core',
      dependencies: { ws: '8.21.3' },
      devDependencies: {
        '@deepseek-ai/cordis': '4.1.0',
        '@deepseek-ai/dsh-tools': productDsh,
        '@deepseek-ai/dsh-tool-executor-native': productDsh,
        zod: '4.4.3',
      },
    }),
  ).toEqual({
    name: 'core',
    dependencies: { ws: '8.21.3' },
    devDependencies: {
      '@deepseek-ai/cordis': '4.2.1',
      '@deepseek-ai/dsh-tools': nextDsh,
      '@deepseek-ai/dsh-tool-registry-native': nextDsh,
      zod: '4.6.6',
    },
  });
  expect(nextManifest({ devDependencies: { zod: '4.4.3' } })).toEqual({
    devDependencies: { zod: '4.4.3' },
  });
});

it('keeps third-party patches and drops patches made for the older DSH', () => {
  expect(
    nextWorkspace(
      [
        `  - '@deepseek-ai/dsh-tools@${productDsh}'`,
        `  '@deepseek-ai/dsh-tool-fs@${productDsh}': patches/@deepseek-ai__dsh-tool-fs@${productDsh}.patch`,
        '  expo@58.0.26: patches/expo@58.0.26.patch',
      ].join('\n'),
    ),
  ).toBe(
    [`  - '@deepseek-ai/dsh-tools@${nextDsh}'`, '  expo@58.0.26: patches/expo@58.0.26.patch'].join(
      '\n',
    ),
  );
});

it('names the Node versions the next DSH accepts', () => {
  const range = '^24.22.3 || >=26.13.1';
  expect(() => assertNodeSupported('24.21.0', range)).toThrow(
    `needs Node ${range}; this is Node 24.21.0`,
  );
  expect(() => assertNodeSupported('26.12.0', range)).toThrow('this is Node 26.12.0');
  expect(() => assertNodeSupported('24.22.3', range)).not.toThrow();
});

it('reads the folder, steps and Vitest arguments', () => {
  expect(parseArgs(['out', '--step', 'test', '--', '--maxWorkers=2'])).toMatchObject({
    steps: ['test'],
    vitest: ['--maxWorkers=2'],
  });
  expect(() => parseArgs([])).toThrow('Usage');
  expect(() => parseArgs(['out', '--step', 'publish'])).toThrow('Usage');
});
