import { requireOptionalNativeModule } from 'expo';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { createErrorReports, recordFatalErrors, type GlobalErrorHandler } from './error-report';

const file = () => new File(Paths.document, 'deepseekbot-last-error.json');
const exceptionFile = () => new File(Paths.document, 'deepseekbot-last-exception.json');

export const errorReports = createErrorReports(
  {
    read() {
      const stored = file();
      return stored.exists ? stored.textSync() : undefined;
    },
    write(text) {
      const stored = file();
      if (!stored.exists) stored.create();
      stored.writeSync(text);
    },
  },
  () => ({
    version: nativeApplicationVersion,
    build: nativeBuildVersion,
    platform: Platform.OS,
    osVersion: String(Platform.Version ?? ''),
  }),
  () => {
    const stored = exceptionFile();
    return stored.exists ? stored.textSync() : undefined;
  },
);

export function installErrorReports(): void {
  requireOptionalNativeModule<{ install(): void }>('CrashNote')?.install();
  const handler = (globalThis as { ErrorUtils?: GlobalErrorHandler }).ErrorUtils;
  if (handler !== undefined)
    recordFatalErrors(handler, (error) => errorReports.record('closed', error));
}
