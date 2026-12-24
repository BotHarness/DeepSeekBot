import { useRef, useState, type ReactElement } from 'react';

import {
  loadRoutineManagementApproval,
  setRoutineManagementApproval,
  type RoutineManagementApproval,
} from '@botharness/host-client/management-grants';
import type { BridgeActions } from './actions.js';
import { bridgeHost } from './bridge.js';
import { ConfirmDialog } from './ds/form-dialog.js';
import { Note } from './ds/note.js';
import { SettingsRow } from './ds/settings-row.js';
import { Switch } from './ds/switch.js';
import type { BotHarnessTranslate } from './locale.js';
import { useMountedResource } from './mounted-resource.js';
import { teamErrorText } from './team-settings.js';

export function RoutineManagementRow({
  botSlug,
  actions,
  disabled,
  t,
}: {
  botSlug: string;
  actions: Pick<BridgeActions, 'teamCall'>;
  disabled: boolean;
  t: BotHarnessTranslate;
}): ReactElement | null {
  const call = actions.teamCall;
  const [state, setState] = useState<RoutineManagementApproval>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const request = useRef(0);
  const mount = useMountedResource<HTMLDivElement>(() => {
    if (call === undefined) return;
    const controller = new AbortController();
    setState(undefined);
    loadRoutineManagementApproval(bridgeHost(call, controller.signal), botSlug).then(
      (value) => {
        if (!controller.signal.aborted) setState(value);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [call, botSlug]);
  if (call === undefined) return null;
  const apply = (enabled: boolean): void => {
    const current = ++request.current;
    setBusy(true);
    setError(undefined);
    setRoutineManagementApproval(bridgeHost(call), botSlug, enabled).then(
      (value) => {
        if (current !== request.current) return;
        setState(value);
        setConfirming(false);
        setBusy(false);
      },
      (failure: unknown) => {
        if (current !== request.current) return;
        setError(teamErrorText(t, failure));
        setBusy(false);
      },
    );
  };
  const visible =
    state !== undefined && state.editable && (state.enabled || state.grants.length > 0);
  return (
    <div ref={mount} data-routine-management={botSlug}>
      {!visible ? null : (
        <>
          <SettingsRow
            title={t('autoApproval.routineManagement')}
            description={t('autoApproval.routineManagementHint')}
            info={{
              label: t('autoApproval.routineManagement'),
              text: t('autoApproval.routineManagementInfo'),
            }}
            data={{ 'data-routine-management-row': state.enabled ? 'on' : 'off' }}
            control={
              <Switch
                label={t('autoApproval.routineManagement')}
                checked={state.enabled}
                disabled={disabled || busy}
                onChange={(checked) => {
                  if (checked) {
                    setError(undefined);
                    setConfirming(true);
                  } else apply(false);
                }}
              />
            }
          />
          {error === undefined || confirming ? null : (
            <Note tone="danger" inset>
              {error}
            </Note>
          )}
        </>
      )}
      {!confirming ? null : (
        <ConfirmDialog
          title={t('autoApproval.routineManagementConfirm')}
          description={`${t('autoApproval.routineManagementHint')} ${t('autoApproval.routineManagementInfo')}`}
          labels={{ close: t('common.close'), cancel: t('common.cancel') }}
          confirmLabel={t('botManagement.turnOn')}
          busy={busy}
          error={error === undefined ? undefined : <Note tone="danger">{error}</Note>}
          onCancel={() => {
            request.current++;
            setBusy(false);
            setError(undefined);
            setConfirming(false);
          }}
          onConfirm={() => apply(true)}
        />
      )}
    </div>
  );
}
