import { Column, DropdownMenu, Text } from '@expo/ui/jetpack-compose';
import { padding, width } from '@expo/ui/jetpack-compose/modifiers';
import { useRef, useState, type ReactNode } from 'react';

import { useDesignTheme } from '../design/theme';
import { materialMenu, space } from '../design/tokens';
import { MaterialMenuGroup } from '../primitives/material-menu.android';
import { RowIcon } from '../primitives/row-icon';
import { useStrings } from '../strings';
import type { HeaderModelMenuActions } from './header-model-menu';
import { ModelBrandIcon } from './model-brand-icon';

export function HeaderModelDropdown({
  name,
  menu,
  trigger,
}: {
  name: string;
  menu: HeaderModelMenuActions;
  trigger(onPress: () => void, label: string): ReactNode;
}) {
  const t = useStrings();
  const theme = useDesignTheme();
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  const close = () => setOpen(false);
  const choose = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    close();
    try {
      await action();
    } catch (cause) {
      menu.onError(cause);
    } finally {
      pending.current = false;
      menu.reload();
    }
  };
  const size = materialMenu.iconSize;
  const color = theme.color.fg;
  return (
    <DropdownMenu expanded={open} onDismissRequest={close} color="transparent" shadowElevation={0}>
      <DropdownMenu.Trigger>
        {trigger(() => {
          if (pending.current) return;
          setOpen(true);
          menu.reload();
        }, t.modelSettings.changeChatModel(name))}
      </DropdownMenu.Trigger>
      <DropdownMenu.Items>
        <Column
          modifiers={[width(materialMenu.width)]}
          verticalArrangement={{ spacedBy: materialMenu.groupGap }}
        >
          {menu.favorites.length === 0 ? null : (
            <>
              <Text
                style={{ typography: 'labelLarge' }}
                modifiers={[padding(space.x4, space.x2, space.x4, 0)]}
              >
                {t.modelSettings.favorites}
              </Text>
              <MaterialMenuGroup
                items={menu.favorites.map(({ key, label, icon, selected, choose: action }) => ({
                  key,
                  label,
                  selected,
                  disabled: action === undefined,
                  icon:
                    icon.kind === 'model' ? (
                      <ModelBrandIcon brand={icon.brand} size={size} color={color} />
                    ) : (
                      <RowIcon
                        name={icon.kind === 'preset' ? 'preset' : 'model'}
                        size={size}
                        color={color}
                      />
                    ),
                  onPress: () => {
                    if (selected) close();
                    else if (action !== undefined) void choose(action);
                  },
                }))}
              />
            </>
          )}
          <MaterialMenuGroup
            items={[
              {
                key: 'browse',
                label: t.modelSettings.browseModels,
                icon: <RowIcon name="model" size={size} color={color} />,
                onPress: () => {
                  close();
                  menu.browse();
                },
                testID: 'chat-header-browse-models',
              },
            ]}
          />
        </Column>
      </DropdownMenu.Items>
    </DropdownMenu>
  );
}
