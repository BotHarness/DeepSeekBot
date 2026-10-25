import { describe, it, expect } from 'vitest';
import { createSourceDrafts, hostDraftKey, cloudDraftKey } from '../src/host/source-drafts';
describe('unsent source drafts', () => {
  it('preserves long text without dropping the envelope and bounds the saved quote preview', async () => {
    let disk: Record<string, string> = {};
    const storage = {
      read: async () => disk,
      write: (value: Record<string, string>) => {
        disk = value;
      },
    };
    const drafts = createSourceDrafts(storage);
    await drafts.ready;
    const body = 'x'.repeat(1000001);
    drafts.setComposer('long', {
      body,
      mentions: [],
      files: [],
      reply: { id: 'original', name: 'Ada', body },
    });
    const reopened = createSourceDrafts(storage);
    await reopened.ready;
    expect(reopened.get('long')).toBe(body);
    expect(reopened.getComposer('long').reply?.body.length).toBeLessThanOrEqual(512);
  });
  it('keeps a pasted-image draft after restart and requires reselection instead of storing image bytes', async () => {
    let disk: Record<string, string> = {};
    const storage = {
      read: async () => disk,
      write: (value: Record<string, string>) => {
        disk = value;
      },
    };
    const drafts = createSourceDrafts(storage);
    await drafts.ready;
    drafts.setComposer('photo', {
      body: 'Keep my reply',
      mentions: [],
      reply: { id: 'question', name: 'Ada', body: 'Photo?' },
      files: [
        {
          id: 'paste',
          name: 'photo.png',
          kind: 'image',
          uri: 'data:image/png;base64,' + 'x'.repeat(200000),
        },
      ],
    });
    const reopened = createSourceDrafts(storage);
    await reopened.ready;
    expect(reopened.get('photo')).toBe('Keep my reply');
    expect(reopened.getComposer('photo').files).toEqual([
      { id: 'paste', name: 'photo.png', kind: 'image', uri: '' },
    ]);
    expect(reopened.getComposer('photo').reply?.id).toBe('question');
  });
  it('restores mention identities, reply target and attachment recovery data without guessing old text', async () => {
    let disk: Record<string, string> = {};
    const storage = {
      read: async () => disk,
      write: (value: Record<string, string>) => {
        disk = value;
      },
    };
    const drafts = createSourceDrafts(storage);
    await drafts.ready;
    drafts.setComposer('group', {
      body: '@Ada hello',
      mentions: [{ kind: 'human', humanId: 'local-human', label: 'Ada', start: 0, end: 4 }],
      reply: { id: 'original', name: 'Ada', body: 'Question' },
      files: [{ id: 'file', name: 'plan.pdf', kind: 'file', uri: 'file:///plan.pdf' }],
    });
    drafts.set('legacy', '@Ada old draft');
    const reopened = createSourceDrafts(storage);
    await reopened.ready;
    expect(reopened.getComposer('group')).toEqual(drafts.getComposer('group'));
    expect(reopened.get('group')).toBe('@Ada hello');
    expect(reopened.getComposer('legacy').mentions).toEqual([]);
  });
  it('keeps colliding channel IDs and accounts separate across reload without transport', async () => {
    let disk: Record<string, string> = {};
    const storage = {
      read: async () => disk,
      write: (value: Record<string, string>) => {
        disk = { ...value };
      },
    };
    const drafts = createSourceDrafts(storage);
    await drafts.ready;
    const a = hostDraftKey('host-a', 'channel', 'same');
    const b = hostDraftKey('host-b', 'channel', 'same');
    const c = cloudDraftKey('account-a', 'org_a', 'same');
    drafts.set(a, 'Unsent A');
    drafts.set(b, 'Unsent B');
    drafts.set(c, 'Cloud');
    const reopened = createSourceDrafts(storage);
    await reopened.ready;
    expect([reopened.get(a), reopened.get(b), reopened.get(c)]).toEqual([
      'Unsent A',
      'Unsent B',
      'Cloud',
    ]);
    expect(reopened.get(cloudDraftKey('account-b', 'org_a', 'same'))).toBe('');
    reopened.set(a, '');
    expect(reopened.get(b)).toBe('Unsent B');
  });
  it('never overwrites input typed while storage is loading', async () => {
    let release: ((raw: unknown) => void) | undefined;
    const drafts = createSourceDrafts({
      read: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      write() {},
    });
    drafts.set('channel', 'New input');
    release?.({ channel: 'Old input' });
    await drafts.ready;
    expect(drafts.get('channel')).toBe('New input');
  });
});
