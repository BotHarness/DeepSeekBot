import { useState, type ReactElement } from 'react';
import type { ReleaseChannel } from '@botharness/host-protocol/release-channel';

import { ConfirmDialog } from './ds/form-dialog.js';
import { Note } from './ds/note.js';
import { SegmentedControl } from './ds/segmented.js';
import { SettingsRow } from './ds/settings-row.js';
import { CopyChip } from './ds/status-block.js';
import type { BotHarnessTranslate } from './locale.js';
import { failureText } from './profile-backup-failure.js';
import type { ReleaseNotesController, ReleaseNotesSnapshot } from './release-notes.js';

function restoreCommand(path: string): string {
  return `tobs profile-backup-restore --file "${path}" --new-home "new-environment" --confirm`;
}

function channelFailure(code: string, t: BotHarnessTranslate): string {
  return code === 'snapshot-changed' || code === 'backup-source-changed'
    ? t('releaseChannel.error.changed')
    : code === 'operation-failed'
      ? t('releaseChannel.error')
      : failureText(code, t);
}

export function ReleaseChannelSetting({
  releaseNotes,
  snapshot,
  t,
}: {
  releaseNotes: ReleaseNotesController;
  snapshot: Pick<ReleaseNotesSnapshot, 'channel' | 'channelChange'>;
  t: BotHarnessTranslate;
}): ReactElement | null {
  const [confirming, setConfirming] = useState(false);
  const { channel: state, channelChange: change } = snapshot;
  if (state === undefined) return null;
  const switching = change.status === 'switching';
  const failure = change.status === 'failed' ? channelFailure(change.code, t) : undefined;
  const choose = (channel: ReleaseChannel): void => {
    releaseNotes.clearChannelFailure();
    if (channel === 'nightly' && state.backupRequired) setConfirming(true);
    else void releaseNotes.setChannel(channel);
  };
  const confirm = async (): Promise<void> => {
    if (await releaseNotes.setChannel('nightly')) setConfirming(false);
  };
  const cancel = (): void => {
    if (switching) return;
    releaseNotes.clearChannelFailure();
    setConfirming(false);
  };
  return (
    <SettingsRow
      title={t('releaseChannel.title')}
      description={t(
        state.channel === 'nightly'
          ? 'releaseChannel.nightlyDescription'
          : state.runningNightly
            ? 'releaseChannel.leavingDescription'
            : 'releaseChannel.stableDescription',
      )}
      data={{ 'data-release-channel': state.channel }}
      control={
        <SegmentedControl<ReleaseChannel>
          id="bh-release-channel"
          label={t('releaseChannel.title')}
          value={state.channel}
          disabled={switching}
          options={[
            { value: 'stable', label: t('releaseChannel.stable') },
            { value: 'nightly', label: t('releaseChannel.nightly') },
          ]}
          onChange={choose}
        />
      }
    >
      {failure !== undefined && !confirming ? <Note tone="danger">{failure}</Note> : null}
      {state.backup !== undefined && (state.channel === 'nightly' || state.runningNightly) ? (
        <>
          <Note>{t('releaseChannel.restore', { version: state.backup.version })}</Note>
          <CopyChip
            value={restoreCommand(state.backup.path)}
            copyLabel={t('release.update.copy')}
            copiedLabel={t('release.update.copied')}
            marker="data-release-channel-restore"
            well
          />
        </>
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title={t('releaseChannel.confirm.title')}
          description={t('releaseChannel.nightlyConfirm')}
          labels={{ close: t('releaseNotes.close'), cancel: t('releaseChannel.confirm.cancel') }}
          confirmLabel={t(
            switching ? 'releaseChannel.confirm.running' : 'releaseChannel.confirm.action',
          )}
          danger={false}
          busy={switching}
          error={failure}
          onCancel={cancel}
          onConfirm={() => {
            void confirm();
          }}
        />
      ) : null}
    </SettingsRow>
  );
}
