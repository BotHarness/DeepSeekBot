#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import semver from 'semver';

import { pnpmCommand } from './dev-package-manager.mjs';
import { productDsh } from './product-artifacts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const nextDsh = '0.4.0-rc.1';
const NEXT_VERSIONS = {
  '@deepseek-ai/cordis': '4.3.0',
  '@deepseek-ai/cordis-plugin-loader': '1.3.0',
  '@deepseek-ai/schemastery': '3.21.0',
};
const NEXT_ZOD = '4.6.6';
const RENAMED = {
  '@deepseek-ai/dsh-tool-executor-native': '@deepseek-ai/dsh-tool-registry-native',
};
const ROOT_PACKAGES = [
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-data',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-session-store',
  '@deepseek-ai/dsh-subagent',
  '@deepseek-ai/dsh-tools',
];
const STEPS = ['install', 'typecheck', 'build', 'test'];
const USAGE = `Usage: node scripts/dsh-next.mjs <new folder> [--step ${STEPS.join('|')}]... [-- <vitest arguments>]

Copies this checkout to a new folder, installs DSH ${nextDsh} there and runs every step.
With --step it runs only those steps in a folder an earlier run prepared.`;

export function nextManifest(manifest) {
  const next = structuredClone(manifest);
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const declared = next[field];
    if (declared === undefined) continue;
    const usesDsh = Object.values(declared).includes(productDsh);
    next[field] = Object.fromEntries(
      Object.entries(declared).map(([name, version]) => {
        if (NEXT_VERSIONS[name] !== undefined) return [name, NEXT_VERSIONS[name]];
        if (name === 'zod' && usesDsh) return [name, NEXT_ZOD];
        if (version !== productDsh) return [name, version];
        return [RENAMED[name] ?? name, nextDsh];
      }),
    );
  }
  return next;
}

export function nextWorkspace(source) {
  return source
    .split('\n')
    .filter((line) => !line.includes(': patches/@deepseek-ai__'))
    .join('\n')
    .replaceAll(`@${productDsh}'`, `@${nextDsh}'`);
}

export function assertNodeSupported(version, range) {
  if (!semver.satisfies(version, range))
    throw new Error(`DSH ${nextDsh} needs Node ${range}; this is Node ${version}`);
}

export function parseArgs(argv) {
  const split = argv.indexOf('--');
  const own = split === -1 ? argv : argv.slice(0, split);
  const vitest = split === -1 ? [] : argv.slice(split + 1);
  const [target, ...rest] = own;
  if (target === undefined || target.startsWith('-')) throw new Error(USAGE);
  const steps = [];
  for (let index = 0; index < rest.length; index += 2) {
    if (rest[index] !== '--step' || !STEPS.includes(rest[index + 1])) throw new Error(USAGE);
    steps.push(rest[index + 1]);
  }
  return { target: resolve(target), steps, vitest };
}

function run(command, args, cwd) {
  const [program, argv] = command === 'pnpm' ? pnpmCommand(args) : [command, args];
  const result = spawnSync(program, argv, {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
  });
  if (result.error !== undefined) throw result.error;
  return result.status ?? 1;
}

function prepare(target) {
  const inside = relative(root, target);
  if (inside === '' || !inside.startsWith('..'))
    throw new Error('The folder must be outside this checkout');
  if (existsSync(target) && readdirSync(target).length > 0)
    throw new Error(`${target} is not empty; choose a new folder`);
  const listed = spawnSync('git', ['ls-files', '-coz', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (listed.status !== 0) throw new Error('git ls-files failed');
  for (const file of listed.stdout.split('\0').filter(Boolean)) {
    const source = join(root, file);
    if (!existsSync(source) || !lstatSync(source).isFile()) continue;
    const copy = join(target, file);
    mkdirSync(dirname(copy), { recursive: true });
    if (file.endsWith('package.json') && !file.includes('/test/')) {
      const next = nextManifest(JSON.parse(readFileSync(source, 'utf8')));
      if (file === 'package.json')
        Object.assign(
          next.devDependencies,
          { '@deepseek-ai/cordis': NEXT_VERSIONS['@deepseek-ai/cordis'] },
          Object.fromEntries(ROOT_PACKAGES.map((name) => [name, nextDsh])),
        );
      writeFileSync(copy, `${JSON.stringify(next, null, 2)}\n`);
    } else if (file === 'pnpm-workspace.yaml') {
      writeFileSync(copy, nextWorkspace(readFileSync(source, 'utf8')));
    } else copyFileSync(source, copy);
  }
  const git = ['-c', 'user.name=dsh-next', '-c', 'user.email=dsh-next@localhost'];
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
    [...git, 'commit', '-qm', `DSH ${nextDsh}`],
  ])
    if (run('git', args, target) !== 0) throw new Error(`git ${args.at(-1)} failed`);
}

const COMMANDS = {
  install: (target) =>
    run('pnpm', ['install', '--no-frozen-lockfile', '--config.engine-strict=false'], target),
  typecheck: (target) =>
    run('pnpm', ['exec', 'tsc', '--noEmit', '-p', 'scripts/dsh-next/tsconfig.json'], target),
  build: (target) => run('pnpm', ['build'], target),
  test: (target, vitest) =>
    run(
      'pnpm',
      ['exec', 'vitest', 'run', '--config', 'scripts/dsh-next/vitest.config.ts', ...vitest],
      target,
    ),
};

function main() {
  const { target, steps, vitest } = parseArgs(process.argv.slice(2));
  if (steps.length === 0) prepare(target);
  const failed = [];
  for (const step of steps.length === 0 ? STEPS : steps) {
    if (step !== 'install') {
      const installed = JSON.parse(
        readFileSync(join(target, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'),
      );
      if (installed.version !== nextDsh)
        throw new Error(`${target} has DSH ${installed.version}, not ${nextDsh}`);
      assertNodeSupported(process.versions.node, installed.engines.node);
    }
    const status = COMMANDS[step](target, vitest);
    console.log(`dsh-next ${step}: ${status === 0 ? 'passed' : `failed (exit ${status})`}`);
    if (status !== 0) failed.push(step);
    if (step === 'install' && status !== 0) break;
  }
  if (failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
