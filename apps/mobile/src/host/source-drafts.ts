import {
  decodeComposerDraft,
  encodeComposerDraft,
  emptyComposerDraft,
  type ComposerDraft,
} from './composer-draft';

export interface DraftStorage {
  read(): Promise<unknown>;
  write(value: Record<string, string>): void;
}
export function createSourceDrafts(storage: DraftStorage) {
  let values: Record<string, string> = {};
  const changed = new Set<string>();
  const listeners = new Set<() => void>();
  const composers = new Map<string, ComposerDraft>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  const ready = storage
    .read()
    .then((raw) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw))
        for (const [key, value] of Object.entries(raw)) {
          if (!changed.has(key) && typeof value === 'string') {
            values[key] = value;
            composers.delete(key);
          }
        }
      storage.write(values);
      publish();
    })
    .catch(() => undefined);
  return {
    ready,
    get: (key: string) => decodeComposerDraft(values[key] ?? '').body,
    getComposer(key: string): ComposerDraft {
      if (values[key] === undefined) return emptyComposerDraft;
      let draft = composers.get(key);
      if (draft === undefined) {
        draft = decodeComposerDraft(values[key]!);
        composers.set(key, draft);
      }
      return draft;
    },
    setComposer(key: string, draft: ComposerDraft) {
      changed.add(key);
      composers.set(key, draft);
      values = { ...values, [key]: encodeComposerDraft(draft) };
      storage.write(values);
      publish();
    },
    set(key: string, value: string) {
      composers.delete(key);
      changed.add(key);
      values = { ...values, [key]: value };
      storage.write(values);
      publish();
    },
    removeWhere(match: (key: string) => boolean) {
      let removed = false;
      for (const key of Object.keys(values))
        if (match(key)) {
          changed.add(key);
          delete values[key];
          composers.delete(key);
          removed = true;
        }
      if (removed) {
        storage.write(values);
        publish();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export const hostDraftKey = (hostId: string, kind: string, id: string) =>
  JSON.stringify(['computer', hostId, kind, id]);
export const cloudDraftKey = (scope: string, organizationId: string, channelId: string) =>
  JSON.stringify(['cloud', scope, organizationId, channelId]);
