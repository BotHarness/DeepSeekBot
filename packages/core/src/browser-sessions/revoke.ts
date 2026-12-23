import { join } from 'node:path';
import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials';

export const BROWSER_SESSION_RECORD = credentialKey('client-connection', 'browser-session');
export const REMOTE_SESSION_RECORD = credentialKey('client-remote-connection', 'browser-session');
const SESSION_RECORDS = [BROWSER_SESSION_RECORD, REMOTE_SESSION_RECORD];

export type BrowserSessionRevokeStatus = 'restarting' | 'restart-required';

export interface BrowserSessionRevokeResult {
  status: BrowserSessionRevokeStatus;
  record: 'removed' | 'absent';
  audited: boolean;
  signIn: { launchUrlFile: string };
}

export type BrowserSessionRevokeErrorCode =
  | 'browser-sessions-revoke-pending'
  | 'credentials-unavailable'
  | 'credentials-read-only'
  | 'credentials-write-failed';

export class BrowserSessionRevokeError extends Error {
  constructor(
    readonly code: BrowserSessionRevokeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BrowserSessionRevokeError';
  }
}

export interface BrowserSessionRevokeDependencies {
  dshHome: string;
  credentials(): Pick<CredentialProvider, 'describeRecord' | 'deleteRecord'> | undefined;
  restarter(): { restart(): void } | undefined;
  audit(entry: { humanId: string; record: 'removed' | 'absent'; restart: boolean }): void;
  log(message: string): void;
}

export interface BrowserSessionRevoke {
  revoke(humanId: string): Promise<BrowserSessionRevokeResult>;
}

export function launchUrlFile(dshHome: string): string {
  return join(dshHome, 'botharness', 'launch-url');
}

export function createBrowserSessionRevoke(
  deps: BrowserSessionRevokeDependencies,
): BrowserSessionRevoke {
  let running = false;
  let accepted = false;
  return {
    async revoke(humanId) {
      if (running || accepted)
        throw new BrowserSessionRevokeError(
          'browser-sessions-revoke-pending',
          'Browser sign-ins are already being revoked; wait for the Host to restart',
        );
      running = true;
      try {
        const credentials = deps.credentials();
        if (credentials === undefined)
          throw new BrowserSessionRevokeError(
            'credentials-unavailable',
            'The Host credential store is not available',
          );
        const states = await Promise.all(
          SESSION_RECORDS.map(async (key) => ({
            key,
            ...(await credentials.describeRecord(key)),
          })),
        );
        const configured = states.filter((state) => state.configured);
        if (configured.some((state) => !state.writable))
          throw new BrowserSessionRevokeError(
            'credentials-read-only',
            'The Host credential store is read-only',
          );
        for (const { key } of configured) {
          await credentials.deleteRecord(key);
          if ((await credentials.describeRecord(key)).configured)
            throw new BrowserSessionRevokeError(
              'credentials-write-failed',
              'The browser sign-in key could not be removed',
            );
        }
        accepted = true;
        const record = configured.length > 0 ? 'removed' : 'absent';
        const restarter = deps.restarter();
        let audited = true;
        try {
          deps.audit({ humanId, record, restart: restarter !== undefined });
        } catch {
          audited = false;
        }
        deps.log(
          `browser-sessions phase=revoked initiator=human record=${record} restart=${restarter === undefined ? 'required' : 'requested'} audited=${String(audited)}`,
        );
        const signIn = { launchUrlFile: launchUrlFile(deps.dshHome) };
        if (restarter === undefined) return { status: 'restart-required', record, audited, signIn };
        restarter.restart();
        return { status: 'restarting', record, audited, signIn };
      } finally {
        running = false;
      }
    },
  };
}
