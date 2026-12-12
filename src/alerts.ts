import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { Activity } from './activity';
import type { AlertKind } from './activity';

const notifications = Platform.OS === 'web' ? null : require('expo-notifications') as typeof import('expo-notifications');
const service = requireOptionalNativeModule<{ setActive(active: boolean): Promise<void> }>('HermesMessaging');
const channel = 'conversation-updates';
const titles: Record<AlertKind, string> = {
  complete: 'Hermes finished working',
  approval: 'Hermes needs your approval',
  clarify: 'Hermes has a question',
  failed: 'Hermes ran into a problem',
};

notifications?.setNotificationHandler({
  async handleNotification() {
    return { shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false };
  },
});

export function useAlerts(scope: string) {
  const key = 'hermes.alerts.' + scope;
  const [enabled, setEnabled] = useState(false);
  const [changing, setChanging] = useState(false);
  const visible = useRef<string | null>(null);
  const setVisibleThread = useCallback((id: string | null) => { visible.current = id; }, []);
  const allowed = useRef(false);
  // Returning from a permission prompt can trigger a foreground check mid-toggle.
  const pending = useRef<{ writing: boolean } | null>(null);

  const activity = useMemo(() => new Activity((sessionId, kind) => {
    if (!allowed.current || (AppState.currentState === 'active' && visible.current === sessionId)) return;
    void notifications?.scheduleNotificationAsync({
      identifier: 'hermes-' + scope + '-' + sessionId,
      content: { title: titles[kind], body: 'Tap to open the conversation.', data: { scope, sessionId }, sound: 'default' },
      trigger: Platform.OS === 'android' ? { channelId: channel } : null,
    }).catch(() => {});
  }, active => {
    if (active && !allowed.current) return;
    void service?.setActive(active).catch(() => {});
  }), [scope]);

  useEffect(() => {
    if (!scope || !notifications) return;
    async function check() {
      if (pending.current?.writing || !notifications) return;
      const operation = { writing: false };
      pending.current = operation;
      const saved = await SecureStore.getItemAsync(key);
      const granted = saved === 'on' && (await notifications.getPermissionsAsync()).granted;
      if (pending.current !== operation) return;
      const wasAllowed = allowed.current;
      allowed.current = granted;
      setEnabled(granted);
      if (activity.all().length && (granted || wasAllowed)) await service?.setActive(granted);
    }
    void check().catch(() => {});
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void check().catch(() => {});
    });
    return () => {
      pending.current = null;
      sub.remove();
      allowed.current = false;
      activity.clear();
      setEnabled(false);
      setChanging(false);
    };
  }, [key, activity, scope]);

  async function toggle(value: boolean) {
    if (!notifications || !scope || pending.current?.writing) return;
    const operation = { writing: true };
    pending.current = operation;
    setChanging(true);
    try {
      if (value) {
        if (Platform.OS === 'android') {
          await notifications.setNotificationChannelAsync(channel, {
            name: 'Replies and approvals', importance: notifications.AndroidImportance.HIGH,
          });
        }
        const permission = await notifications.requestPermissionsAsync();
        if (pending.current !== operation) return;
        if (!permission.granted) {
          Alert.alert('Notifications are off', 'Allow notifications for Hermes Mobile in your phone settings.', [
            { text: 'Cancel' }, { text: 'Settings', onPress: () => void Linking.openSettings() },
          ]);
          return;
        }
      }
      await SecureStore.setItemAsync(key, value ? 'on' : 'off');
      if (pending.current !== operation) return;
      allowed.current = value;
      setEnabled(value);
      if (!value) {
        await Promise.all([service?.setActive(false), notifications.dismissAllNotificationsAsync()]);
      } else if (activity.all().length) {
        await service?.setActive(true);
      }
    } catch {
      if (pending.current === operation) {
        Alert.alert('Could not update notifications', 'Check your notification settings and try again.');
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setChanging(false);
      }
    }
  }
  return { enabled, changing, toggle, activity, setVisibleThread };
}

export function useAlertTarget(scope: string, ready: boolean) {
  const [target, setTarget] = useState<{ scope: string; sessionId: string }>();
  useEffect(() => {
    setTarget(undefined);
    if (!notifications || !ready) return;
    function receive(response: import('expo-notifications').NotificationResponse | null) {
      if (!response) return;
      notifications?.clearLastNotificationResponse();
      const data = response.notification.request.content.data;
      if (scope && data?.scope === scope && typeof data.sessionId === 'string') {
        setTarget({ scope, sessionId: data.sessionId });
      }
    }
    const sub = notifications.addNotificationResponseReceivedListener(receive);
    receive(notifications.getLastNotificationResponse());
    return () => sub.remove();
  }, [scope, ready]);
  return { target: ready && target?.scope === scope ? target.sessionId : undefined, clear: () => setTarget(undefined) };
}

export async function forgetAlerts(scope: string) {
  if (!notifications || !scope) return;
  await Promise.all([
    SecureStore.deleteItemAsync('hermes.alerts.' + scope),
    notifications.dismissAllNotificationsAsync(),
  ]);
}
