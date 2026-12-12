import { usePreventRemove } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { PairScanner } from './PairScanner';
import * as Clipboard from 'expo-clipboard';
import { useRef, useState } from 'react';
import { Alert, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import type { useAlerts } from './alerts';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { MobileRoutes } from '../App';
import { Gateway, errorText, validateConnection } from './gateway';
import type { Connection } from './gateway';
import { feedback } from './haptics';
import { pairPhone, readPairingCode, sameGateway } from './pairing';
import { ActionButton, ConnectionStatus, Icon, IconButton, useColors } from './ui';

type Props = {
  hasDrafts: boolean;
  alerts: Pick<ReturnType<typeof useAlerts>, 'enabled' | 'changing' | 'toggle'>;
  startScan?: boolean;
  connection: Connection | null;
  status: 'offline' | 'connecting' | 'online';
  saveConnection: (connection: Connection | null) => Promise<void>;
  navigation: NativeStackNavigationProp<MobileRoutes, 'Connection'>;
};

function confirmAction(title: string, message: string, label: string) {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm(message));
  return new Promise<boolean>(resolve => Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
    { text: label, style: 'destructive', onPress: () => resolve(true) },
  ], { cancelable: false }));
}

function Field({ label, value, onChange, placeholder, secret = false, url = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
  url?: boolean;
}) {
  const colors = useColors();
  const [visible, setVisible] = useState(false);
  return <View style={[styles.field, { borderColor: colors.separator }]}>
    <View style={styles.fieldBody}>
      <Text style={[styles.fieldLabel, { color: colors.secondary }]}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder}
        placeholderTextColor={colors.secondary} autoCapitalize="none" autoCorrect={false}
        keyboardType={url ? 'url' : 'default'} secureTextEntry={secret && !visible}
        style={[styles.fieldInput, { color: colors.text }]} />
    </View>
    {secret && <IconButton name={visible ? 'eye-off-outline' : 'eye-outline'}
      label={visible ? 'Hide ' + label : 'Show ' + label} onPress={() => setVisible(previous => !previous)} />}
  </View>;
}

export function ConnectionScreen({ alerts, connection, hasDrafts, status, saveConnection, navigation, startScan }: Props) {
  const colors = useColors();
  const headerHeight = useHeaderHeight();
  const [url, setUrl] = useState(connection?.paired ? '' : connection?.url ?? '');
  const [token, setToken] = useState('');
  const [manual, setManual] = useState(Platform.OS === 'web');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [scanning, setScanning] = useState(Boolean(startScan));
  const busy = useRef(false);
  usePreventRemove(saving, () => {});

  async function apply(getConnection: () => Promise<Connection | null | undefined>) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setScanning(false);
    setProblem('');
    Keyboard.dismiss();
    try {
      const next = await getConnection();
      if (next === undefined) return;
      await saveConnection(next);
      feedback('confirm');
      requestAnimationFrame(() => navigation.goBack());
    } catch (cause) {
      setProblem(errorText(cause));
    } finally {
      setSaving(false);
      busy.current = false;
    }
  }

  async function pair(input: string) {
    const { url: origin } = readPairingCode(input);
    // Ask before exchanging the single-use code, so cancellation leaves it valid.
    if (!(connection?.paired && connection.url === origin) && !await confirmReplacement()) return;
    return pairPhone(input, Platform.OS);
  }

  async function confirmReplacement() {
    if (!connection || (!hasDrafts && !alerts.enabled)) return true;
    return confirmAction('Remove local data?', 'This will clear saved drafts, unread markers and notification settings for this gateway.', 'Continue');
  }

  async function connectManually() {
    const next = validateConnection({ url, token });
    if (sameGateway(connection, next)) return next;
    const host = new URL(next.url).hostname;
    if (next.url.startsWith('http:') && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
      const ok = await confirmAction('Connect over HTTP?',
        'The gateway token and messages will travel without HTTPS to ' + host + '. Continue only on a trusted private network or VPN.', 'Connect');
      if (!ok) return;
    }
    const probe = new Gateway({ event() {}, request() {}, close() {} });
    try {
      await probe.connect(next);
    } finally {
      probe.close();
    }
    if (await confirmReplacement()) return next;
  }

  if (scanning) return <PairScanner onClose={() => setScanning(false)}
    onScan={code => void apply(() => pair(code))} />;

  return <KeyboardAvoidingView behavior={Platform.select({ ios: 'padding', android: 'height' })}
    keyboardVerticalOffset={headerHeight} style={[styles.root, { backgroundColor: colors.grouped }]}>
    <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.root}>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}>
        {connection && <View style={[styles.group, styles.summary, { backgroundColor: colors.surface }]}>
          <Icon name="desktop-outline" />
          <View style={styles.summaryBody}>
            <Text numberOfLines={1} style={[styles.summaryText, { color: colors.text }]}>{new URL(connection.url).host}</Text>
            <ConnectionStatus label={status === 'online' ? 'Connected' : status === 'connecting' ? 'Connecting' : 'Offline'}
              tone={status === 'online' ? 'good' : status === 'connecting' ? 'waiting' : 'idle'} />
          </View>
        </View>}
        {connection && !manual && Platform.OS !== 'web' && <View style={[styles.group, styles.summary, { backgroundColor: colors.surface }]}>
          <Icon name="notifications-outline" />
          <View style={styles.summaryBody}>
            <Text style={[styles.summaryText, { color: colors.text }]}>Notifications</Text>
            <Text style={{ color: colors.secondary }}>Replies, approvals and questions</Text>
          </View>
          <Switch accessibilityLabel="Notifications" value={alerts.enabled} disabled={alerts.changing || saving}
            onValueChange={value => void alerts.toggle(value)} trackColor={{ true: colors.accent }} />
        </View>}
        {saving ? <Text style={[styles.summaryText, { color: colors.secondary }]} accessibilityLiveRegion="polite">Connecting…</Text>
          : !manual ? <>
            <Text style={[styles.detail, { color: colors.secondary }]}>
              Open Hermes Mobile on your PC and scan the code it shows. Each code works once.
            </Text>
            <ActionButton label="Scan QR code" icon="scan-outline" onPress={() => { setProblem(''); setScanning(true); }} />
            <SettingsRow label="Paste pairing code" icon="clipboard-outline"
              onPress={() => void apply(async () => pair(await Clipboard.getStringAsync()))} />
            <SettingsRow label="Manual setup" icon="options-outline" onPress={() => { setProblem(''); setManual(true); }} />
          </> : <>
            <Text style={[styles.detail, { color: colors.secondary }]}>Use a direct connection to your own Hermes Webapp over HTTPS or a private VPN.</Text>
            <View style={[styles.group, { backgroundColor: colors.surface }]}>
              <Field label="Gateway address" placeholder="https://hermes.example.com" value={url} onChange={value => { setToken(''); setUrl(value); }} url />
              <Field label="Deployment session token" placeholder="Paste token" value={token} onChange={setToken} secret />
            </View>
            <ActionButton label="Save and connect" onPress={() => void apply(connectManually)} />
            {Platform.OS !== 'web' && <ActionButton label="Back to pairing" quiet onPress={() => { setProblem(''); setManual(false); }} />}
          </>}
        {!!problem && <Text accessibilityLiveRegion="polite" style={[styles.problem, { color: colors.danger }]}>{problem}</Text>}
        {connection && !saving && <SettingsRow label="Forget gateway" icon="trash-outline" danger
          onPress={() => void apply(async () => await confirmReplacement() ? null : undefined)} />}
      </ScrollView>
    </SafeAreaView>
  </KeyboardAvoidingView>;
}

function SettingsRow({ label, icon, onPress, danger }: {
  label: string;
  icon: 'qr-code-outline' | 'clipboard-outline' | 'options-outline' | 'trash-outline';
  onPress: () => void;
  danger?: boolean;
}) {
  const colors = useColors();
  const tint = danger ? colors.danger : colors.accent;
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    onPress={onPress} android_ripple={{ color: colors.pressed }}
    style={({ pressed }) => [styles.settingRow, { backgroundColor: pressed ? colors.pressed : colors.surface, borderColor: colors.separator }]}>
    <Icon name={icon} size={21} color={tint} />
    <Text style={[styles.rowText, styles.summaryBody, { color: danger ? colors.danger : colors.text }]}>{label}</Text>
    {!danger && <Icon name="chevron-forward" size={16} color={colors.secondary} />}
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  form: { padding: 17, gap: 16, width: '100%', maxWidth: 620, alignSelf: 'center' },
  group: { borderRadius: 13, overflow: 'hidden' },
  summary: { paddingHorizontal: 15, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', gap: 13 },
  summaryBody: { flex: 1, gap: 4 },
  summaryText: { fontSize: 16, fontWeight: '600' },
  field: { minHeight: 62, flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 13, borderBottomWidth: StyleSheet.hairlineWidth },
  fieldBody: { flex: 1 },
  fieldLabel: { fontSize: 13 },
  fieldInput: { padding: 0, paddingTop: 4, fontSize: 16, minHeight: 31 },
  settingRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 11, borderRadius: 10, overflow: 'hidden' },
  rowText: { fontSize: 16 },
  problem: { fontSize: 14, lineHeight: 21 },
  detail: { fontSize: 16, lineHeight: 23, marginHorizontal: 4 },
});
