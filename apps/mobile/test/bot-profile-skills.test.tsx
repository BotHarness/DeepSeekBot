// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MethodRefused } from '@botharness/host-client/client-errors';

vi.mock('expo-router', () => ({ useIsFocused: () => true }));
vi.mock('react-native', async () => ({
  ...(await import('./react-native-shim')),
  Platform: { OS: 'android' },
  Keyboard: { dismiss() {} },
}));
vi.mock('../src/ui/primitives/action-menu-button', () => ({
  ActionMenuButton: ({ label, onOpen }: { label: string; onOpen(): void }) => (
    <button type="button" aria-label={label} onClick={onOpen} />
  ),
}));
vi.mock('../src/ui/primitives/read-failure', () => ({ ReadFailure: () => null }));
vi.mock('../src/ui/primitives/settings-row', () => ({
  SettingsHeading: ({ children }: { children: string }) => <h2>{children}</h2>,
  SettingsRow: ({
    title,
    testID,
    accessory,
  }: {
    title: string;
    testID: string;
    accessory?: ReactNode;
  }) => (
    <div data-testid={testID}>
      {title}
      {accessory}
    </div>
  ),
  SettingsGroupItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { useBotSkillRows, type BotSkillsSource } from '../src/ui/chat/bot-profile-skills';
import { appDialogs } from '../src/ui/primitives/dialog-state';
import { t } from '../src/ui/strings';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Probe({ source }: { source: BotSkillsSource }) {
  return useBotSkillRows(source, true).map((row) => <div key={row.key}>{row.render()}</div>);
}

async function choose(text: string) {
  const dialog = appDialogs.getSnapshot();
  if (!dialog) throw new Error('Expected a dialog');
  const index = dialog.actions.findIndex((action) => action.text === text);
  expect(index).toBeGreaterThanOrEqual(0);
  await act(async () => appDialogs.choose(index, dialog.id));
}

it('lists Memory Skills and only deletes the targeted Bot Skill after confirmation', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  const makeSkill = (name: string) => ({
    name,
    description: 'Disposable test Skill',
    path: '.agents/skills/' + name + '/SKILL.md',
    userInvocable: true,
  });
  let skills = ['qa-skill', 'other-skill'].map(makeSkill);
  const call = vi.fn(async (method: string, args?: Record<string, unknown>) => {
    if (method === 'botSkills') return { skills };
    if (method !== 'botSkillRemove') throw new Error('Unexpected Host method');
    skills = skills.filter((skill) => skill.name !== args?.['name']);
    return { name: args?.['name'] };
  });
  const push = new Set<(channelIds: readonly string[]) => void>();
  const source: BotSkillsSource = {
    slug: 'ada',
    channelId: 'ada-dm',
    client: {
      call,
      onSkills(listener) {
        push.add(listener);
        return () => push.delete(listener);
      },
    },
  };
  const pressActions = () => {
    const button = node.querySelector<HTMLButtonElement>('button');
    if (button === null) throw new Error('Expected Skill actions');
    expect(button.getAttribute('aria-label')).toBe(t.botSkillMenu('qa-skill'));
    act(() => button.click());
  };
  try {
    await act(async () => root.render(<Probe source={source} />));
    expect(node.querySelector('h2')?.textContent).toBe(t.botSkills);
    expect(node.textContent).toContain('/qa-skill');
    pressActions();
    await choose(t.botSkillRemove);
    expect(appDialogs.getSnapshot()?.title).toBe(t.botSkillRemoveConfirm('qa-skill'));
    await choose(t.cancel);
    expect(call).not.toHaveBeenCalledWith('botSkillRemove', expect.anything());

    pressActions();
    await choose(t.botSkillRemove);
    await choose(t.botSkillRemove);
    expect(call).toHaveBeenCalledWith('botSkillRemove', { slug: 'ada', name: 'qa-skill' });
    expect(node.textContent).not.toContain('/qa-skill');
    expect(node.textContent).toContain('/other-skill');

    skills = [...skills, makeSkill('new-skill')];
    await act(async () => {
      for (const listener of push) listener(['other-dm']);
    });
    expect(node.textContent).not.toContain('/new-skill');
    await act(async () => {
      for (const listener of push) listener(['ada-dm']);
    });
    expect(node.textContent).toContain('/new-skill');

    const unavailable: BotSkillsSource = {
      slug: 'other-bot',
      client: {
        async call() {
          throw new MethodRefused('bot-not-found', 'This member cannot manage this Bot');
        },
      },
    };
    await act(async () => root.render(<Probe source={unavailable} />));
    expect(node.querySelector('h2')).toBeNull();
    expect(node.textContent).not.toContain('/new-skill');
  } finally {
    act(() => root.unmount());
    appDialogs.dismiss();
  }
  expect(push.size).toBe(0);
});
