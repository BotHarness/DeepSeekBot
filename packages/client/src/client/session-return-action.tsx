import { Button } from './ds/button.js';
import { Icon } from './ds/icon.js';
import { useRef, useState, type RefCallback, type ReactElement } from 'react';

import { MenuItemButton } from './ds/menu.js';
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';

import type { BridgeActions } from './actions.js';
import { PersonaBotAvatar } from './avatar.js';
import { BotIcon } from './bot-icon.js';
import type { SessionBotOwner } from './bridge.js';
import { LOCALE_NS } from './locale.js';
import { NativeSessionAccount } from './native-session-account.js';
import { useMountedResource } from './mounted-resource.js';
import {
  markSessionsTourSeen,
  startDshSessionsTour,
  takeSessionsTourPending,
} from './onboarding-sessions-tour.js';

export interface SessionReturnInjected {
  resolveOwner: (sessionId: string, signal: AbortSignal) => Promise<SessionBotOwner | undefined>;
  returnToBot: (botSlug: string) => Promise<void>;
  lockPermission?: (botSlug: string) => () => void;
  readSessions?: BridgeActions['readSessions'];
}

export type SessionReturnActionProps = PropsRuntime<'conversation.session.header.actions'> &
  PropsLocale<typeof LOCALE_NS> &
  InjectFace<SessionReturnInjected>;

export type SessionReturnMenuItemProps = PropsRuntime<'sidebar.workspaces.session.menu.item'> &
  PropsLocale<typeof LOCALE_NS> &
  InjectFace<SessionReturnInjected>;

export type SessionOwnerLeadingProps = PropsRuntime<'sidebar.session.row.leading'> &
  PropsLocale<typeof LOCALE_NS> &
  InjectFace<Pick<SessionReturnInjected, 'resolveOwner'>>;

interface SessionOwnerResolution {
  sessionId: string;
  owner?: SessionBotOwner;
}

function useSessionOwner(
  sessionId: string,
  resolveOwner: SessionReturnInjected['resolveOwner'],
  onScopeMount?: () => void,
): {
  resolution: SessionOwnerResolution | undefined;
  mount: RefCallback<HTMLSpanElement>;
  generation: React.RefObject<number>;
} {
  const [resolved, setResolved] = useState<SessionOwnerResolution>();
  const generation = useRef(0);
  const mount = useMountedResource<HTMLSpanElement>(() => {
    ++generation.current;
    onScopeMount?.();
    const controller = new AbortController();
    void resolveOwner(sessionId, controller.signal)
      .then((owner) => {
        if (!controller.signal.aborted)
          setResolved(owner === undefined ? { sessionId } : { sessionId, owner });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolved({ sessionId });
      });
    return () => {
      ++generation.current;
      controller.abort();
    };
  }, [sessionId, resolveOwner]);
  return {
    resolution: resolved?.sessionId === sessionId ? resolved : undefined,
    mount,
    generation,
  };
}

export function SessionReturnAction({
  sessionId,
  resolveOwner,
  returnToBot,
  lockPermission,
  readSessions,
  t,
}: SessionReturnActionProps): ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { resolution, mount, generation } = useSessionOwner(sessionId, resolveOwner, () => {
    setBusy(false);
    setFailed(false);
  });
  const owner = resolution?.owner;

  const open = async (): Promise<void> => {
    if (owner === undefined) return;
    const requestGeneration = generation.current;
    setBusy(true);
    setFailed(false);
    try {
      await returnToBot(owner.botSlug);
    } catch {
      if (generation.current === requestGeneration) setFailed(true);
    } finally {
      if (generation.current === requestGeneration) setBusy(false);
    }
  };
  const tourMount = useMountedResource<HTMLSpanElement>(() => {
    markSessionsTourSeen();
    const shownSteps = takeSessionsTourPending();
    if (shownSteps === undefined) return;
    return startDshSessionsTour(t, sessionId, shownSteps, () => void open());
  }, [sessionId, owner?.botSlug]);
  const chatBotSlug = owner?.role === 'orchestrator' ? owner.botSlug : undefined;
  const permissionMount = useMountedResource<HTMLSpanElement>(
    () => (chatBotSlug === undefined ? undefined : lockPermission?.(chatBotSlug)),
    [sessionId, chatBotSlug, lockPermission],
  );
  return (
    <>
      <span ref={mount} hidden aria-hidden="true" />
      {chatBotSlug === undefined ? null : <span ref={permissionMount} hidden aria-hidden="true" />}
      {owner === undefined ? null : <span ref={tourMount} hidden aria-hidden="true" />}
      {owner === undefined || readSessions === undefined ? null : (
        <NativeSessionAccount
          botSlug={owner.botSlug}
          sessionId={sessionId}
          readSessions={readSessions}
          t={t}
        />
      )}
      {owner === undefined ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="bh-session-return-action"
          icon={
            <PersonaBotAvatar
              personaBotId={owner.botSlug}
              name={owner.displayName}
              src={owner.avatar}
              appearance={owner.appearance}
              avatarSeed={owner.avatarSeed}
              size={20}
              indicator={false}
              t={t}
            />
          }
          disabled={busy}
          onClick={() => void open()}
        >
          {failed
            ? t('sessions.return.failed')
            : t('sessions.return.action', { name: owner.displayName })}
        </Button>
      )}
    </>
  );
}

export function SessionOwnerLeading({
  sessionId,
  resolveOwner,
  t,
}: SessionOwnerLeadingProps): ReactElement | null {
  const { resolution, mount } = useSessionOwner(sessionId, resolveOwner);
  const owner = resolution?.owner;
  return (
    <>
      <span ref={mount} hidden aria-hidden="true" />
      {resolution === undefined ? null : owner === undefined ? (
        <span hidden data-bh-native-session-owner="unowned" data-session-id={sessionId} />
      ) : (
        <PersonaBotAvatar
          personaBotId={owner.botSlug}
          name={owner.displayName}
          src={owner.avatar}
          appearance={owner.appearance}
          avatarSeed={owner.avatarSeed}
          size={16}
          indicator={false}
          className="bh-native-session-owner"
          t={t}
        />
      )}
    </>
  );
}

export function SessionReturnMenuItem({
  sessionId,
  useMenuOpenState,
  resolveOwner,
  returnToBot,
  t,
}: SessionReturnMenuItemProps): ReactElement | null {
  const [, setMenuOpen] = useMenuOpenState();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { resolution, mount, generation } = useSessionOwner(sessionId, resolveOwner, () => {
    setBusy(false);
    setFailed(false);
  });
  const owner = resolution?.owner;

  return (
    <>
      <span ref={mount} hidden aria-hidden="true" />
      {owner === undefined ? null : (
        <MenuItemButton
          icon={<BotIcon icon="bot" size={16} />}
          disabled={busy}
          separatorBefore
          onSelect={() => {
            const requestGeneration = generation.current;
            setBusy(true);
            setFailed(false);
            void returnToBot(owner.botSlug)
              .then(() => {
                if (generation.current === requestGeneration) setMenuOpen(false);
              })
              .catch(() => {
                if (generation.current === requestGeneration) setFailed(true);
              })
              .finally(() => {
                if (generation.current === requestGeneration) setBusy(false);
              });
          }}
        >
          {failed ? t('sessions.return.failed') : t('sessions.return.label')}
        </MenuItemButton>
      )}
    </>
  );
}

export type SessionPermissionSourceProps = PropsRuntime<'conversation.input.permission'> &
  PropsLocale<typeof LOCALE_NS> &
  InjectFace<{ openAccess: () => Promise<void> }>;

export function SessionPermissionSource({
  openAccess,
  t,
}: SessionPermissionSourceProps): ReactElement {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={<Icon name="folder-key" size={16} />}
      disabled={state === 'busy'}
      onClick={() => {
        setState('busy');
        openAccess().then(
          () => setState('idle'),
          () => setState('failed'),
        );
      }}
    >
      {state === 'failed' ? t('sessions.permission.failed') : t('sessions.permission.managed')}
    </Button>
  );
}
