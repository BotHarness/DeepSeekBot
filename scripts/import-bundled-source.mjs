import { build } from 'esbuild';

export async function importBundledSource(entry) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  });
  return import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  );
}
