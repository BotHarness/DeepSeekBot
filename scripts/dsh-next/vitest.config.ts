import { fileURLToPath } from 'node:url';
import type { Plugin, UserWorkspaceConfig } from 'vitest/config';
import base from '../../vitest.config.js';

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');
const localRoot = local('./');
const replacements = new Map([
  ['@deepseek-ai/dsh-session', local('./session.ts')],
  ['@deepseek-ai/dsh-session-projection', local('./session-projection.ts')],
  ['@deepseek-ai/dsh-subagent', local('./subagent.ts')],
  ['@deepseek-ai/dsh-tools', local('./tools.ts')],
  ['@deepseek-ai/dsh-tool-executor-native', local('./legacy-executor.ts')],
]);

const legacyModules: Plugin = {
  name: 'dsh-next-legacy-modules',
  enforce: 'pre',
  resolveId(source, importer) {
    const replacement = replacements.get(source);
    return replacement !== undefined && !importer?.startsWith(localRoot) ? replacement : null;
  },
};

const baselineOnly = {
  'compares files or patches with the baseline DSH packages': [
    'retains the exact licensed rc2 Desktop distribution inputs',
    'keeps the exact build baseline separate from forward admission',
    'keeps the committed product patch in sync with the installed DSH standard preset',
    'matches the current shared preview runtime build byte for byte',
    'lists everything a real lint, format and typecheck run uses',
    'registers and calls native tools in independent disposable scopes on the pinned Host',
    'native Go adapter forwards actual per-conversation IDs',
    'retries a Session file open after',
    'retries a Session file reveal after',
  ],
  'reproduces a fault of the baseline DSH': [
    'reproduces the exact root guard with the real renderer',
    'reproduces unknown-session from the real Conversation binding guard',
    'reproduces all-deferred declarations without a new series',
  ],
  'releases an Agent with an addition from the patch for the baseline DSH': [
    'continues a native quota turn on an engine, then resumes DSH on the same Session',
    'switches back to claude without announcing a rebuild',
  ],
  'loads a second Session class, which DSH 0.3 exports as a type only': [
    'persists a native timed answer through the authenticated',
  ],
  'mounts the baseline sign-in cookies, which DSH 0.3 moved to another package': [
    'honors Connection admission and Peer lifetime on the mounted appearance route',
    'removes only the DSH signing record, keeps other credentials and restarts',
    'still revokes when the audit write fails and says so',
  ],
};

const root = fileURLToPath(new URL('../..', import.meta.url));

const projects = (base.test?.projects ?? []) as UserWorkspaceConfig[];

export default {
  ...base,
  root,
  test: {
    ...base.test,
    testNamePattern: new RegExp(`^(?!.*(?:${Object.values(baselineOnly).flat().join('|')}))`, 'u'),
    projects: projects.map((project) => ({
      ...project,
      root,
      plugins: [legacyModules, ...(project.plugins ?? [])],
    })),
  },
};
