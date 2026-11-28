import type { ComponentProps } from 'react';
import { Platform, View } from 'react-native';
import { space } from '../design/tokens';
import { TextField } from './text-field';
import { SettingsFormItem } from './settings-form';
import { useSettingsFormPlace } from './settings-form-context';
import { SettingsSection } from './settings-row';
import { Text } from './text';

export function CreationField(props: ComponentProps<typeof TextField>) {
  const form = useSettingsFormPlace() !== false;
  if (form) {
    const { supportingText, ...field } = props;
    return (
      <SettingsSection
        {...(props.accessibilityLabel ? { title: props.accessibilityLabel } : {})}
        {...(typeof supportingText === 'string' ? { footer: supportingText } : {})}
      >
        <SettingsFormItem row>
          <TextField {...field} inCard />
        </SettingsFormItem>
      </SettingsSection>
    );
  }
  if (Platform.OS !== 'android')
    return (
      <View style={{ gap: space.x2 }}>
        {props.accessibilityLabel ? <Text strong>{props.accessibilityLabel}</Text> : null}
        <TextField {...props} />
      </View>
    );
  return (
    <SettingsSection {...(props.accessibilityLabel ? { title: props.accessibilityLabel } : {})}>
      <View style={{ padding: space.x4 }}>
        <TextField {...props} />
      </View>
    </SettingsSection>
  );
}
