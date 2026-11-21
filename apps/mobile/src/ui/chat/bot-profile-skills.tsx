import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';

import {
  loadBotSkills,
  removeBotSkill,
  type BotSkillRow,
} from '@botharness/host-client/bot-skills';
import { errorText } from '@botharness/host-client/bot-settings';
import { hostLacksMethod, MethodRefused } from '@botharness/host-client/client-errors';
import type { HostClient } from '@botharness/host-client/client';
import type { HostCall } from '@botharness/host-client/host-answer';
import { space } from '../design/tokens';
import { ActionMenuButton, type MenuAction } from '../primitives/action-menu-button';
import { confirmDestructive, showActionMenu, showAppDialog } from '../primitives/app-dialog';
import { LoadingIndicator } from '../primitives/loading-indicator';
import { ReadFailure } from '../primitives/read-failure';
import { SettingsGroupItem, SettingsHeading, SettingsRow } from '../primitives/settings-row';
import { useStrings } from '../strings';
import type { ProfileRow } from './profile-shell';
import { useProfileFocusEffect } from './profile-visibility';

export interface BotSkillsSource {
  client: HostCall & Pick<HostClient, 'onSkills'>;
  slug: string;
  channelId?: string | undefined;
}

type SkillRead =
  | { kind: 'ready'; skills: BotSkillRow[] }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string };

export function useBotSkillRows(
  source: BotSkillsSource | undefined,
  active: boolean,
): ProfileRow[] {
  const t = useStrings();
  const [result, setResult] = useState<{ source: BotSkillsSource; value: SkillRead }>();
  const reader = useRef<{ source: BotSkillsSource; reload(): void }>(undefined);
  const removing = useRef(false);
  const [pending, setPending] = useState<{ source: BotSkillsSource; name: string }>();

  useProfileFocusEffect(
    useCallback(() => {
      if (source === undefined || !active) return;
      const { client, slug, channelId } = source;
      let generation = 0;
      let live = true;
      const reload = () => {
        const request = ++generation;
        const finish = (value: SkillRead) => {
          if (live && request === generation) setResult({ source, value });
        };
        void loadBotSkills(client, slug).then(
          (skills) => finish({ kind: 'ready', skills }),
          (error: unknown) =>
            finish(
              hostLacksMethod(error) ||
                (error instanceof MethodRefused &&
                  (error.code === 'bot-not-found' || error.code === 'gateway/method-not-found'))
                ? { kind: 'unavailable' }
                : { kind: 'failed', message: errorText(error) },
            ),
        );
      };
      reader.current = { source, reload };
      reload();
      const unsubscribe = client.onSkills?.((channelIds) => {
        if (channelId !== undefined && channelIds.includes(channelId)) reload();
      });
      return () => {
        live = false;
        reader.current = undefined;
        unsubscribe?.();
      };
    }, [source, active]),
  );

  if (source === undefined || !active) return [];
  const value = result?.source === source ? result.value : undefined;
  if (value?.kind === 'unavailable') return [];
  const remove = async (name: string) => {
    if (reader.current?.source !== source || removing.current) return;
    removing.current = true;
    setPending({ source, name });
    try {
      await removeBotSkill(source.client, source.slug, name);
      setResult((current) =>
        current?.source === source && current.value.kind === 'ready'
          ? {
              source,
              value: {
                kind: 'ready',
                skills: current.value.skills.filter((skill) => skill.name !== name),
              },
            }
          : current,
      );
      if (reader.current?.source === source) reader.current.reload();
    } catch (error) {
      if (reader.current?.source === source)
        showAppDialog(t.botSkillRemoveFailed, errorText(error), [{ text: t.done }]);
    } finally {
      removing.current = false;
      setPending(undefined);
    }
  };

  const heading: ProfileRow = {
    key: 'memory:skills-heading',
    render: () => <SettingsHeading>{t.botSkills}</SettingsHeading>,
  };
  if (value === undefined || value.kind === 'failed') {
    return [
      heading,
      {
        key: 'memory:skills-status',
        render: () => (
          <View style={{ padding: space.x5 }}>
            {value === undefined ? (
              <LoadingIndicator size="control" />
            ) : (
              <ReadFailure
                title={t.botSkillsLoadFailed}
                detail={value.message}
                onRetry={() => reader.current?.reload()}
              />
            )}
          </View>
        ),
      },
    ];
  }
  if (value.skills.length === 0)
    return [
      heading,
      {
        key: 'memory:skills-empty',
        render: () => (
          <SettingsGroupItem on="raised" first last>
            <SettingsRow on="raised" title={t.botSkillsEmpty} testID="bot-skills-empty" />
          </SettingsGroupItem>
        ),
      },
    ];
  return [
    heading,
    ...value.skills.map(({ name, description }, index) => {
      const action: MenuAction = {
        label: t.botSkillRemove,
        icon: 'remove',
        destructive: true,
        run: () =>
          confirmDestructive(
            t.botSkillRemoveConfirm(name),
            t.botSkillRemoveHint,
            t.botSkillRemove,
            () => remove(name),
          ),
      };
      return {
        key: `memory:skill:${name}`,
        render: () => (
          <SettingsGroupItem
            on="raised"
            first={index === 0}
            last={index === value.skills.length - 1}
          >
            <SettingsRow
              on="raised"
              testID={`bot-skill-${name}`}
              title={`/${name}`}
              detail={description || undefined}
              accessory={
                pending?.source === source && pending.name === name ? (
                  <LoadingIndicator size="control" />
                ) : (
                  <ActionMenuButton
                    label={t.botSkillMenu(name)}
                    testID={`bot-skill-actions-${name}`}
                    disabled={pending?.source === source}
                    actions={[action]}
                    onOpen={() =>
                      showActionMenu(`/${name}`, [
                        {
                          text: action.label,
                          icon: action.icon,
                          style: 'destructive',
                          onPress: action.run,
                        },
                      ])
                    }
                  />
                )
              }
            />
          </SettingsGroupItem>
        ),
      };
    }),
  ];
}
