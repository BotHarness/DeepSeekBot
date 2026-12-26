import { Context } from '@deepseek-ai/cordis';
import { SandboxPolicyService, setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import { SessionId, SessionStore, type Session } from '@deepseek-ai/dsh-session';
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection';
import { ApprovalService, setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import { mountPermissionTracking } from '../../src/features/workspaces/plugin.js';
import { createTempRoot } from '../helpers.js';

export interface Notice {
  sessionId: string;
  channelId: string;
  body: string;
  settle(saved: boolean): Promise<void>;
}

export async function orchestratorPermissionHost(bots: Readonly<Record<string, string>>) {
  const memory = createTempRoot('orchestrator-permission-');
  const ctx = new Context();
  const store = new SessionStore(ctx);
  new SessionProjectionRegistry(ctx);
  await ctx
    .plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: memory })
    .await();
  await ctx.plugin(ApprovalService, { policy: 'ask' }).await();
  const sessions = new Map<string, Session>(
    Object.keys(bots).map((id) => [id, store.create(SessionId(id), { meta: { cwd: memory } })]),
  );
  const notices: Notice[] = [];
  const warnings: string[] = [];
  let fullAccess = false;
  let dmFails = false;
  let admitting = '';
  const core = {
    ownership: {
      resolve: (sessionId: string) => ({
        sessionId,
        botSlug: bots[sessionId]!,
        rootRole: 'orchestrator',
        provenance: 'created',
      }),
    },
    registry: { get: (slug: string) => ({ slug }), memoryDirFor: () => memory },
    assignmentAccess: {
      get: () => (fullAccess ? { mode: 'danger-full-access', scope: 'chat' } : undefined),
    },
    channels: {
      getOrCreateDm: (_human: unknown, botSlug: string) => {
        if (dmFails) throw new Error('database is locked');
        return { id: `dm-${botSlug}` };
      },
      appendMessage: (_human: unknown, channelId: string, message: { body: string }) => {
        let finish!: (saved: boolean) => void;
        const saving = new Promise<void>((resolve, reject) => {
          finish = (saved) => (saved ? resolve() : reject(new Error('disk full')));
        });
        notices.push({
          sessionId: admitting,
          channelId,
          body: message.body,
          async settle(saved) {
            finish(saved);
            await saving.catch(() => undefined);
            await Promise.resolve();
          },
        });
        return saving;
      },
    },
  };
  const mount = async () => {
    let tracking!: ReturnType<typeof mountPermissionTracking>;
    const fiber = ctx.plugin({
      name: 'permission-tracking',
      apply(child: Context) {
        const quiet = Object.create(child, {
          logger: { value: { warn: (text: string) => warnings.push(text) } },
        }) as Context;
        tracking = mountPermissionTracking(quiet, core as never);
      },
    });
    await fiber.await();
    return { fiber, tracking };
  };
  let mounted = await mount();
  return {
    notices,
    warnings,
    async admit(id: string) {
      admitting = id;
      const denial = mounted.tracking.admitSession(sessions.get(id)!);
      await new Promise((resolve) => setImmediate(resolve));
      return denial;
    },
    permission(id: string) {
      const session = sessions.get(id)!;
      return {
        mode: ctx.get('sandboxPolicy')!.resolve({ session }).mode,
        approval: ctx.get('approval')!.overrideOf(session),
      };
    },
    setting: () => ({
      mode: fullAccess ? 'danger-full-access' : 'workspace-write',
      approval: 'ask',
    }),
    failDms(fails: boolean) {
      dmFails = fails;
    },
    flipSetting() {
      fullAccess = !fullAccess;
    },
    changeMode(id: string) {
      const session = sessions.get(id)!;
      const { mode } = ctx.get('sandboxPolicy')!.resolve({ session });
      setSandboxMode(
        session,
        mode === 'danger-full-access' ? 'workspace-write' : 'danger-full-access',
      );
    },
    changeApproval(id: string) {
      const session = sessions.get(id)!;
      setApprovalPolicy(
        session,
        ctx.get('approval')!.overrideOf(session) === 'never' ? 'ask' : 'never',
      );
    },
    async restart() {
      await mounted.fiber.dispose();
      mounted = await mount();
    },
    close: () => ctx.fiber.dispose(),
  };
}
