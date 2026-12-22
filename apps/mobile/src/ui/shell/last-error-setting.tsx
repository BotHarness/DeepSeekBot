import * as Clipboard from 'expo-clipboard';
import { useState, useSyncExternalStore } from 'react';

import { errorReportText } from '../../host/error-report';
import { errorReports } from '../../host/native-error-report';
import { SHEET_GROUP } from '../chat/sheet';
import { SettingsRow } from '../primitives/settings-row';
import { useStrings } from '../strings';

export function LastErrorSetting() {
  const t = useStrings();
  const report = useSyncExternalStore(errorReports.subscribe, errorReports.latest);
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  if (report === undefined) return null;
  const time = new Date(report.at).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const state =
    copied === 'copied'
      ? t.copied
      : copied === 'failed'
        ? t.errorReport.copyFailed
        : t.errorReport.lastHint;
  return (
    <SettingsRow
      on={SHEET_GROUP}
      title={t.errorReport.lastTitle}
      icon="history"
      detail={`${time} · ${state}`}
      testID="settings-last-error"
      onPress={() => {
        void Clipboard.setStringAsync(errorReportText(report)).then(
          () => setCopied('copied'),
          () => setCopied('failed'),
        );
      }}
    />
  );
}
