import { Image } from 'expo-image';
import { Platform } from 'react-native';

export const IMAGE_MEMORY_LIMIT_BYTES = 128 * 1024 * 1024;

export function limitImageMemory(): void {
  if (Platform.OS === 'ios') Image.configureCache({ maxMemoryCost: IMAGE_MEMORY_LIMIT_BYTES });
}
