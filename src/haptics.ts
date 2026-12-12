import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

export function feedback(kind: 'selection' | 'confirm' = 'selection') {
  if (Platform.OS === 'web') return;
  const confirm = kind === 'confirm';
  const pulse = Platform.OS === 'android'
    ? Haptics.performAndroidHapticsAsync(confirm ? Haptics.AndroidHaptics.Confirm : Haptics.AndroidHaptics.Context_Click)
    : confirm ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light) : Haptics.selectionAsync();
  void pulse.catch(() => {});
}
