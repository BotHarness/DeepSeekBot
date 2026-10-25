import { useCallback, useSyncExternalStore } from 'react';
import { createSourceDrafts } from '../src/host/source-drafts';
import type { ComposerDraft } from '../src/host/composer-draft';
export const sourceDrafts = createSourceDrafts({ read: async () => ({}), write() {} });
export function useComposerDraft(key: string) {
  const value = useSyncExternalStore(sourceDrafts.subscribe, () => sourceDrafts.getComposer(key));
  const set = useCallback(
    (update: ComposerDraft | ((previous: ComposerDraft) => ComposerDraft)) =>
      sourceDrafts.setComposer(
        key,
        typeof update === 'function' ? update(sourceDrafts.getComposer(key)) : update,
      ),
    [key],
  );
  return [value, set] as const;
}
