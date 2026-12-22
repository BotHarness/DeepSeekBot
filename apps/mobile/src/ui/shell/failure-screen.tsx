import * as Clipboard from 'expo-clipboard';
import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View, type ViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { errorReportText } from '../../host/error-report';
import { errorReports } from '../../host/native-error-report';
import { useDesignTheme } from '../design/theme';
import { space } from '../design/tokens';
import { Button } from '../primitives/button';
import { Text } from '../primitives/text';
import { useMounted } from '../mounted';
import { useStrings } from '../strings';
import { leaveScreen } from './leave-screen';

function FailureContent({
  kind,
  title,
  hint,
  error,
  onRetry,
  onLeave,
}: {
  kind: 'screen' | 'app';
  title: string;
  hint: string;
  error: Error;
  onRetry(): void;
  onLeave?: (() => void) | undefined;
}) {
  const t = useStrings();
  const theme = useDesignTheme();
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const record = useMounted<ViewInstance>(
    () => queueMicrotask(() => errorReports.record(kind, error)),
    [kind, error],
  );
  const copy = () => {
    const report = errorReports.latest();
    if (report === undefined) return;
    void Clipboard.setStringAsync(errorReportText(report)).then(
      () => setCopied('copied'),
      () => setCopied('failed'),
    );
  };
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.color.base }}>
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: space.x6,
          gap: space.x4,
        }}
      >
        <View ref={record} style={{ gap: space.x2 }}>
          <Text accessibilityRole="alert" variant="title">
            {title}
          </Text>
          <Text variant="support" tone="muted">
            {hint}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.x2 }}>
          <Button
            testID="failure-retry"
            tone="primary"
            symbol="refresh"
            label={t.tryAgain}
            onPress={onRetry}
          />
          {onLeave === undefined ? null : (
            <Button testID="failure-leave" label={t.back} onPress={onLeave} />
          )}
          <Button
            testID="failure-copy"
            variant="text"
            label={copied === 'copied' ? t.copied : t.errorReport.copy}
            onPress={copy}
          />
        </View>
        {copied === 'failed' ? <Text tone="danger">{t.errorReport.copyFailed}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export function ScreenFailure({ error, retry }: ErrorBoundaryProps) {
  const t = useStrings();
  const router = useRouter();
  return (
    <FailureContent
      kind="screen"
      title={t.errorReport.screenTitle}
      hint={t.errorReport.hint}
      error={error}
      onRetry={() => void retry()}
      onLeave={router.canGoBack() ? () => leaveScreen(router) : undefined}
    />
  );
}

export function AppFailure({ error, retry }: ErrorBoundaryProps) {
  const t = useStrings();
  return (
    <FailureContent
      kind="app"
      title={t.errorReport.appTitle}
      hint={t.errorReport.hint}
      error={error}
      onRetry={() => void retry()}
    />
  );
}
