import type { Context } from '@deepseek-ai/cordis';
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent';
import type { ToolCallId } from '@deepseek-ai/dsh-llm';
import type {
  ResolvedToolSet,
  ToolDefinition,
  ToolExecution,
  ToolExecutionResult,
} from '@deepseek-ai/dsh-tools';
import { installedDshVersion } from '../telemetry/service.js';

declare module '@deepseek-ai/cordis' {
  interface Events {
    'skills/change'(): void;
  }
}

export const HOST_INCOMPATIBLE = 'HOST_INCOMPATIBLE';

export class HostIncompatibleError extends Error {
  override readonly name = 'HostIncompatibleError';
  readonly code = HOST_INCOMPATIBLE;

  constructor(
    readonly capability: string,
    readonly dshVersion: string | undefined,
    cause?: unknown,
  ) {
    super(
      `${HOST_INCOMPATIBLE}: This Tobs version does not support DSH ${dshVersion ?? '(unknown version)'}: ${capability} is unavailable. Update Tobs, then retry.${cause === undefined ? '' : ` Original error: ${errorText(cause)}`}`,
      cause === undefined ? undefined : { cause },
    );
  }
}

export type HostCapabilityState = 'current' | 'legacy' | 'missing';

export interface HostCapabilityReport {
  toolPresentation: HostCapabilityState;
  toolExecution: HostCapabilityState;
}

interface HostTools {
  setExecutor?: unknown;
  setRoot?: unknown;
  resolve?: unknown;
  presentAs?: unknown;
  execute?: unknown;
}

interface HostLogger {
  warn?: (message: string) => void;
}

function errorText(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error))
    .replace(/\s+/gu, ' ')
    .slice(0, 300);
}

function hostTools(ctx: Context): HostTools {
  const tools: unknown = Reflect.get(ctx, 'tools');
  return typeof tools === 'object' && tools !== null ? (tools as HostTools) : {};
}

function hostLogger(ctx: Context): HostLogger | undefined {
  const logger: unknown = Reflect.get(ctx, 'logger');
  return (typeof logger === 'object' && logger !== null) || typeof logger === 'function'
    ? (logger as HostLogger)
    : undefined;
}

function isShapeMismatch(error: unknown): boolean {
  return error instanceof TypeError;
}

export function probeHostCapabilities(ctx: Context): HostCapabilityReport {
  const tools = hostTools(ctx);
  const executor = typeof tools.setExecutor === 'function' || typeof tools.setRoot === 'function';
  const execute = typeof tools.execute === 'function';
  return {
    toolPresentation: executor
      ? 'current'
      : typeof tools.presentAs === 'function'
        ? 'legacy'
        : 'missing',
    toolExecution: !execute ? 'missing' : executor ? 'current' : 'legacy',
  };
}

export function degradeHostCapability(
  ctx: Context,
  capability: string,
  error?: unknown,
): () => void {
  const version = installedDshVersion();
  hostLogger(ctx)?.warn?.(
    `botharness.host_capability.degraded capability=${capability} dsh=${version ?? 'unknown'}${error === undefined ? ' reason=missing' : ` error=${JSON.stringify(errorText(error))}`}`,
  );
  return () => undefined;
}

export function installHostSkillInvalidation(
  ctx: Context,
  attached: (invalidate: () => void) => () => void,
): () => void {
  const registry = hostSkillRegistry<{
    registerProvider?: (
      create: (control: { invalidate(): void }) => {
        name: string;
        list(): Promise<readonly never[]>;
        get(): Promise<undefined>;
      },
    ) => () => void;
  }>(ctx);
  if (typeof registry?.registerProvider !== 'function')
    return requireHostCapability('skills.registerProvider');
  let detach = (): void => {};
  const dispose = registry.registerProvider((control) => {
    detach = attached(() => control.invalidate());
    return {
      name: 'botharness-memory-skill-changes',
      async list() {
        return [];
      },
      async get() {
        return undefined;
      },
    };
  });
  return () => {
    detach();
    dispose();
  };
}

export function onHostSkillsChange(ctx: Context, changed: () => void): () => void {
  return ctx.on('skills/change', changed, { global: true });
}

export function hostSkillAgent(ctx: Context, sessionId: string | undefined): Agent | undefined {
  return sessionId === undefined
    ? undefined
    : ctx.agents.list().find((agent) => agent.session.id === sessionId);
}

export function onHostSkillAgentsChange(ctx: Context, changed: () => void): () => void {
  const created = ctx.on(
    'agent/created',
    () => {
      changed();
      return undefined;
    },
    { global: true },
  );
  const disposed = ctx.on('agent/disposed', changed, { global: true });
  return () => {
    created();
    disposed();
  };
}

export function hostSkillRegistry<Registry>(ctx: Context): Registry | undefined {
  const skills: unknown = Reflect.get(ctx, 'skills');
  return typeof skills === 'object' &&
    skills !== null &&
    typeof Reflect.get(skills, 'list') === 'function' &&
    typeof Reflect.get(skills, 'get') === 'function'
    ? (skills as Registry)
    : undefined;
}

export function hostAgentPresets<Presets>(ctx: Context): Presets | undefined {
  const presets: unknown = Reflect.get(ctx, 'get')?.call(ctx, 'agentPresets');
  return typeof presets === 'object' &&
    presets !== null &&
    typeof Reflect.get(presets, 'serviceFor') === 'function' &&
    typeof Reflect.get(presets, 'acquireScope') === 'function'
    ? (presets as Presets)
    : undefined;
}

export const nativeSkillHost = {
  agentFor: hostSkillAgent,
  presets: hostAgentPresets,
  registry: hostSkillRegistry,
  degrade: degradeHostCapability,
  installInvalidation: installHostSkillInvalidation,
  onSkillsChange: onHostSkillsChange,
  onAgentsChange: onHostSkillAgentsChange,
};

export function hostSessionStore<Store>(ctx: Context): Store | undefined {
  const sessions: unknown = Reflect.get(ctx, 'sessions');
  return typeof sessions === 'object' &&
    sessions !== null &&
    typeof Reflect.get(sessions, 'prepare') === 'function' &&
    typeof Reflect.get(sessions, 'enter') === 'function' &&
    typeof Reflect.get(sessions, 'announce') === 'function' &&
    typeof Reflect.get(sessions, 'get') === 'function' &&
    typeof Reflect.get(sessions, 'flush') === 'function'
    ? (sessions as Store)
    : undefined;
}

interface HostSessionData {
  flush(): Promise<void>;
  close(): Promise<void>;
}

interface HostSessionDataService {
  create(id: string, meta: unknown): Promise<HostSessionData>;
  open(id: string, options: { mode: 'write' }): Promise<HostSessionData>;
}

function hostSessionDataService(ctx: Context): HostSessionDataService | undefined {
  const service: unknown = Reflect.get(ctx, 'get')?.call(ctx, 'sessionData');
  return typeof service === 'object' &&
    service !== null &&
    typeof Reflect.get(service, 'create') === 'function' &&
    typeof Reflect.get(service, 'open') === 'function'
    ? (service as HostSessionDataService)
    : undefined;
}

async function openHostSession(
  ctx: Context,
  service: HostSessionDataService,
  id: string,
  create: unknown,
): Promise<{ session: unknown; handle: HostSessionData }> {
  const sessions = hostSessionStore<{
    prepare(data: HostSessionData, options: { mode: 'create' | 'restore' }): unknown;
  }>(ctx);
  if (sessions === undefined) return requireHostCapability('sessions.prepare');
  const handle =
    create === undefined
      ? await service.open(id, { mode: 'write' })
      : await service.create(id, create);
  try {
    const session = sessions.prepare(handle, { mode: create === undefined ? 'restore' : 'create' });
    await handle.flush();
    return { session, handle };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

export function hostSessionPersistence<Persistence>(ctx: Context): Persistence | undefined {
  const persistence: unknown = Reflect.get(ctx, 'get')?.call(ctx, 'sessionPersistence');
  if (
    typeof persistence !== 'object' ||
    persistence === null ||
    typeof Reflect.get(persistence, 'create') !== 'function' ||
    typeof Reflect.get(persistence, 'open') !== 'function' ||
    typeof Reflect.get(persistence, 'stat') !== 'function'
  )
    return undefined;
  const service = hostSessionDataService(ctx);
  if (service === undefined) return persistence as Persistence;
  const { stat } = persistence as { stat(id: string): Promise<unknown> };
  return {
    stat: (id: string) => stat.call(persistence, id),
    openSession: (id: string, create: unknown) => openHostSession(ctx, service, id, create),
  } as Persistence;
}

export function requireHostCapability(capability: string, cause?: unknown): never {
  throw new HostIncompatibleError(capability, installedDshVersion(), cause);
}

const agentExecutors = new WeakMap<Agent, Promise<void>>();

export async function installAgentNativeTools(ctx: Context, agent: Agent): Promise<() => void> {
  if (probeHostCapabilities(ctx).toolPresentation !== 'current') return installNativeTools(ctx);
  let installing = agentExecutors.get(agent);
  if (installing === undefined) {
    installing = installNativeTools(ctx).then(() => {
      ctx.effect(
        () => () => {
          agentExecutors.delete(agent);
        },
        'botharness: Agent native executor lifetime',
      );
    });
    agentExecutors.set(agent, installing);
    installing.catch(() => {
      agentExecutors.delete(agent);
    });
  }
  await installing;
  return () => undefined;
}

export async function installNativeTools(ctx: Context, exposeTools = true): Promise<() => void> {
  const presentation = probeHostCapabilities(ctx).toolPresentation;
  const rooted = rootedTools(ctx);
  if (rooted !== undefined) return rooted.setRoot(nativeRoot(exposeTools));
  if (presentation === 'current') {
    const executor = await nativeExecutor(ctx);
    return ctx.tools.setExecutor(
      exposeTools
        ? executor
        : {
            describe: (tools) => ({ schemas: [], knownNames: tools.map((tool) => tool.name) }),
            execute: (input) => executor.execute(input),
          },
    );
  }
  if (!exposeTools)
    return ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembly = await next();
      Object.assign(assembly, { tools: [] });
      return assembly;
    });
  if (presentation === 'missing') return degradeHostCapability(ctx, 'tools.presentAs');
  const legacy = hostTools(ctx) as { presentAs(mode: 'native'): unknown };
  try {
    const dispose = legacy.presentAs('native');
    return typeof dispose === 'function'
      ? (dispose as () => void)
      : degradeHostCapability(ctx, 'tools.presentAs disposer');
  } catch (error) {
    if (!isShapeMismatch(error)) throw error;
    return degradeHostCapability(ctx, 'tools.presentAs', error);
  }
}

interface ToolSource {
  get(name: string, scope?: Agent): ToolDefinition | undefined;
  getAll(scope?: Agent): readonly ToolDefinition[];
}

interface RootedTools extends ToolSource {
  setRoot(
    root: ToolSource & { register(): never; include(source: ToolSource): () => void },
  ): () => void;
  include(source: ToolSource): () => void;
}

function rootedTools(ctx: Context): RootedTools | undefined {
  const tools = hostTools(ctx);
  return typeof tools.setRoot === 'function' ? (tools as RootedTools) : undefined;
}

function nativeRoot(exposeTools: boolean): Parameters<RootedTools['setRoot']>[0] {
  const sources = new Set<ToolSource>();
  const visible = (): ToolSource[] => (exposeTools ? [...sources] : []);
  return {
    register: () => {
      throw new Error('Register Tobs tools through ctx.tools');
    },
    include: (source) => {
      sources.add(source);
      return () => {
        sources.delete(source);
      };
    },
    get: (name, scope) => {
      for (const source of visible()) {
        const definition = source.get(name, scope);
        if (definition !== undefined) return definition;
      }
      return undefined;
    },
    getAll: (scope) => visible().flatMap((source) => source.getAll(scope)),
  };
}

export function registerConditionalTool(
  ctx: Context,
  definition: ToolDefinition,
  when: () => boolean,
): () => void {
  const rooted = rootedTools(ctx);
  if (rooted === undefined) return ctx.tools.register(definition, { when });
  return rooted.include({
    get: (name) => (name === definition.name && when() ? definition : undefined),
    getAll: () => (when() ? [definition] : []),
  });
}

export interface NativeToolSelection {
  toolSet?: ResolvedToolSet;
  dispose(): void;
}

export async function selectNativeTools(
  ctx: Context,
  input: Parameters<Context['tools']['resolve']>[0],
): Promise<NativeToolSelection | undefined> {
  if (rootedTools(ctx) !== undefined) return { dispose: () => undefined };
  if (typeof hostTools(ctx).resolve !== 'function') return undefined;
  const toolSet = await ctx.tools.resolve(input);
  return { toolSet, dispose: () => toolSet.dispose() };
}

export function selectedToolDefinition(
  agent: Agent,
  name: string,
  toolSet: ResolvedToolSet | undefined,
): ToolDefinition | undefined {
  return toolSet === undefined
    ? rootedTools(agent.ctx)?.get(name, agent)
    : toolSet.view(agent).get(name);
}

export function executedToolDefinition(
  execution: ToolExecution & { definition?: ToolDefinition },
): ToolDefinition | undefined {
  return execution.toolSet === undefined
    ? execution.definition
    : execution.agent && execution.toolSet.view(execution.agent).get(execution.name);
}

async function nativeExecutor(
  ctx: Context,
): Promise<
  InstanceType<typeof import('@deepseek-ai/dsh-tool-executor-native').NativeToolExecutor>
> {
  try {
    const { NativeToolExecutor } = await import('@deepseek-ai/dsh-tool-executor-native');
    return new NativeToolExecutor(ctx);
  } catch (error) {
    return requireHostCapability('the native tool executor', error);
  }
}

export interface DirectNativeCall {
  callId: ToolCallId;
  name: string;
  arguments: unknown;
  agent?: Agent;
  toolSet?: ResolvedToolSet;
  signal: AbortSignal;
}

export async function executeNativeTool(
  ctx: Context,
  input: DirectNativeCall,
): Promise<ToolExecutionResult> {
  const execution = probeHostCapabilities(ctx).toolExecution;
  if (execution === 'missing') return requireHostCapability('tools.execute');
  if (execution === 'legacy') {
    const legacy = hostTools(ctx) as {
      execute(input: DirectNativeCall): Promise<ToolExecutionResult>;
    };
    return legacy.execute(input);
  }
  const batch = await ctx.tools.execute({
    calls: [
      {
        type: 'tool-call',
        id: input.callId,
        name: input.name,
        arguments: JSON.stringify(input.arguments),
      },
    ],
    ...(input.agent === undefined ? {} : { agent: input.agent }),
    ...(input.toolSet === undefined ? {} : { toolSet: input.toolSet }),
    signal: input.signal,
  });
  if (batch.results.length !== 1 || batch.results[0]?.callId !== input.callId)
    throw new Error('Native tool executor returned an uncorrelated direct-call result');
  return batch.results[0].result;
}

export interface NativeModelSelection {
  current: ModelSelection | undefined;
  assembled: ModelSelection | undefined;
}

export function installNativeModelSelection(
  ctx: Context,
  agent: Agent,
  selection: NativeModelSelection,
): () => void {
  if (typeof agent.model?.select === 'function') {
    if (selection.current !== undefined) agent.model.select(selection.current);
    return optionalDisposer(ctx, 'model selection', () => installModelSelection(ctx));
  }
  const installLegacy: (ctx: Context, selection: NativeModelSelection) => unknown =
    installModelSelection;
  return optionalDisposer(ctx, 'legacy model selection', () => installLegacy(ctx, selection));
}

function optionalDisposer(ctx: Context, capability: string, install: () => unknown): () => void {
  try {
    const dispose = install();
    return typeof dispose === 'function'
      ? (dispose as () => void)
      : degradeHostCapability(ctx, `${capability} disposer`);
  } catch (error) {
    if (!isShapeMismatch(error)) throw error;
    return degradeHostCapability(ctx, capability, error);
  }
}

export function selectNativeModel(
  agent: Agent | undefined,
  selection: ModelSelection | undefined,
): void {
  if (selection !== undefined && typeof agent?.model?.select === 'function')
    agent.model.select(selection);
}

export function onHostWaterfall<Payload, Result>(
  ctx: Context,
  name: string,
  listener: (payload: Payload, next: () => Promise<Result>) => Promise<Result>,
  options: { global: true; prepend?: boolean },
): void {
  const on = ctx.on.bind(ctx) as unknown as (
    event: string,
    handler: typeof listener,
    settings: typeof options,
  ) => () => void;
  on(name, listener, options);
}
