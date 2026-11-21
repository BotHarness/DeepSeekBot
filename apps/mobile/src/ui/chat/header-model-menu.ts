import { applyModelPreset, sameModel, type BotModel } from '@botharness/host-client/bot-settings';
import type { HostClient } from '@botharness/host-client/client';
import { modelChoiceKey } from '@botharness/host-client/model-catalog';
import {
  modelRoutes,
  modelSettingsResource,
  setModelGroup,
  setModelRoute,
} from '@botharness/host-client/model-settings';
import type { ModelBrand } from '@botharness/host-client/shared/model-brand';
import type { useStrings } from '../strings';
import { modelEntryLabel, restingLabel } from './composer-labels';
import { keptEffort, keptGroupEffort } from './model-route-text';

type Favorite = {
  key: string;
  label: string;
  icon: { kind: 'model'; brand: ModelBrand | undefined } | { kind: 'group' | 'preset' };
  selected: boolean;
  choose?: () => Promise<void>;
};

export type HeaderModelMenuActions = {
  favorites: readonly Favorite[];
  reload(): void;
  browse(): void;
  onError(cause: unknown): void;
};

export function headerModelMenu(
  client: HostClient,
  slug: string,
  value: BotModel,
  t: ReturnType<typeof useStrings>,
  actions: Omit<HeaderModelMenuActions, 'favorites'>,
): HeaderModelMenuActions {
  const scope = { kind: 'bot' as const, slug };
  const { orchestrator, groups } = modelRoutes(value);
  const groupId = groups.orchestratorGroupId;
  const previousGroupEffort =
    (groupId === undefined ? orchestrator?.reasoningEffort : groups.orchestratorGroupEffort) ?? '';
  const resource = modelSettingsResource(client, scope);
  const write = (operation: () => Promise<void>) => () => resource.write(operation);
  const favorites = (value.favorites ?? []).flatMap((choice): Favorite[] => {
    const key = modelChoiceKey(choice);
    switch (choice.kind) {
      case 'preset': {
        const preset = value.presets.find((item) => item.id === choice.id);
        if (preset === undefined) return [];
        return [
          {
            key,
            label: preset.name,
            icon: { kind: 'preset' },
            selected: value.plan?.sourcePresetId === preset.id,
            choose: write(async () => {
              await applyModelPreset(client, slug, preset.id);
            }),
          },
        ];
      }
      case 'group': {
        const group = value.groups?.find((item) => item.id === choice.id);
        if (group === undefined) return [];
        const resting = group.restingUntil;
        const usable =
          resting === undefined &&
          group.routes.some(
            (route) =>
              value.models.find((entry) => sameModel(entry, route))?.credential === undefined,
          );
        const effort = keptGroupEffort(value, group, previousGroupEffort);
        return [
          {
            key,
            label: resting === undefined ? group.name : `${group.name} · ${restingLabel(resting)}`,
            icon: { kind: 'group' },
            selected: groupId === group.id,
            ...(usable
              ? {
                  choose: write(() =>
                    setModelGroup(client, scope, value, group.id, 'orchestrator', effort),
                  ),
                }
              : {}),
          },
        ];
      }
      case 'model': {
        const entry = value.models.find((item) => sameModel(item, choice));
        if (entry === undefined) return [];
        const label = modelEntryLabel(entry);
        const detail =
          entry.credential === 'missing'
            ? t.modelNeedsKey(entry.providerName)
            : entry.credential === 'invalid'
              ? t.modelKeyInvalid(entry.providerName)
              : entry.restingUntil !== undefined
                ? restingLabel(entry.restingUntil)
                : entry.providerName;
        const effort = keptEffort(entry, orchestrator);
        const usable = entry.credential === undefined && entry.restingUntil === undefined;
        return [
          {
            key,
            label: `${label.name} · ${detail}`,
            icon: { kind: 'model', brand: label.brand },
            selected: groupId === undefined && sameModel(entry, orchestrator),
            ...(usable
              ? {
                  choose: write(() =>
                    setModelRoute(client, scope, value, 'orchestrator', {
                      provider: entry.provider,
                      model: entry.model,
                      ...(effort === '' ? {} : { reasoningEffort: effort }),
                    }),
                  ),
                }
              : {}),
          },
        ];
      }
    }
  });
  return { ...actions, favorites };
}
