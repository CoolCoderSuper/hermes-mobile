import Ionicons from '@expo/vector-icons/Ionicons';
import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { StyleProp, TextStyle } from 'react-native';

export const light = {
  background: '#f7f8f5', surface: '#ffffff', grouped: '#edf0ea', pressed: '#e1e9e4', text: '#1b2523',
  secondary: '#4c5b58', separator: '#d0d9d2', accent: '#226552', tint: '#e0eee6', onAccent: '#ffffff',
  good: '#226552', warning: '#815309', danger: '#a13832', code: '#e8eee9', discord: '#4d55b2',
};

export const dark = {
  background: '#141618', surface: '#1b1e21', grouped: '#0f1113', pressed: '#262a2d', text: '#edf0ea',
  secondary: '#a4adae', separator: '#2e3235', accent: '#76cdb5', tint: '#1b3530', onAccent: '#102922',
  good: '#76cdb5', warning: '#f8c47a', danger: '#ffaaa6', code: '#262a2d', discord: '#a0a7ff',
};

export const ColorContext = createContext(light);
export const useColors = () => useContext(ColorContext);

export type IconName = keyof typeof Ionicons.glyphMap;

export function RuneIcon({ size = 32 }: { size?: number }) {
  return <Image source={require('../assets/icon.png')} accessible={false}
    style={{ width: size, height: size, borderRadius: size / 4 }} />;
}

export function SelectableText({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  // iOS Text can copy the whole view. A read-only UITextView provides the native range handles.
  return Platform.OS === 'ios'
    ? <TextInput multiline readOnly scrollEnabled={false} dataDetectorTypes="link"
        style={[style, { padding: 0 }]}>{children}</TextInput>
    : <Text selectable style={style}>{children}</Text>;
}

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
  const colors = useColors();
  return <Ionicons name={name} size={size} color={color ?? colors.accent} aria-hidden />;
}

export function IconButton({ name, label, onPress, filled = false, disabled = false, size = filled ? 24 : 22 }: {
  name: IconName;
  label: string;
  onPress: () => void;
  filled?: boolean;
  disabled?: boolean;
  size?: number;
}) {
  const colors = useColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled}
    android_ripple={filled ? { color: colors.tint, foreground: true } : { color: colors.pressed, borderless: true }}
    style={({ pressed }) => [
      styles.iconButton, filled && { backgroundColor: disabled ? colors.tint : colors.accent, overflow: 'hidden' },
      filled && disabled && { borderWidth: 1, borderColor: colors.secondary },
      !filled && pressed && { backgroundColor: colors.pressed }, pressed && filled && styles.pressed,
    ]}>
    <Icon name={name} size={size} color={disabled ? colors.secondary : filled ? colors.onAccent : colors.accent} />
  </Pressable>;
}

export function ActionButton({ label, onPress, icon, quiet = false, disabled = false }: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  quiet?: boolean;
  disabled?: boolean;
}) {
  const colors = useColors();
  const foreground = disabled ? colors.secondary : quiet ? colors.accent : colors.onAccent;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled}
    android_ripple={{ color: colors.pressed, foreground: true }}
    style={({ pressed }) => [
      styles.action, { backgroundColor: quiet || disabled ? colors.grouped : colors.accent },
      pressed && styles.pressed,
    ]}>
    {icon && <Icon name={icon} size={19} color={foreground} />}
    <Text style={[styles.actionText, { color: foreground }]}>{label}</Text>
  </Pressable>;
}

export function ConnectionStatus({ label, tone }: { label: string; tone: 'good' | 'waiting' | 'idle' }) {
  const colors = useColors();
  const tint = tone === 'good' ? colors.good : tone === 'waiting' ? colors.warning : colors.secondary;
  return <View style={styles.status} accessibilityLabel={label}>
    <View style={[styles.statusDot, { backgroundColor: tint }]} />
    <Text numberOfLines={1} style={[styles.statusText, { color: colors.secondary }]}>{label}</Text>
  </View>;
}

const styles = StyleSheet.create({
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  action: { minHeight: 48, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, overflow: 'hidden' },
  actionText: { fontSize: 16, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  pressed: { opacity: 0.8 },
  status: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 7 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: 13, flexShrink: 1 },
});
