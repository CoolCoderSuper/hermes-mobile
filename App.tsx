import { DarkTheme, DefaultTheme, NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { isRunningInExpoGo } from 'expo';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, View, useColorScheme } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ChatScreen } from './src/ChatScreen';
import { ConnectionScreen } from './src/ConnectionScreen';
import { ConversationsScreen } from './src/ConversationsScreen';
import { loadPairing, savePairing } from './src/connectionStore';
import type { Pairing } from './src/connectionStore';
import type { Connection, Session } from './src/gateway';
import { ColorContext, dark, IconButton, light, RuneIcon } from './src/ui';
import { useHermes } from './src/useHermes';
import { forgetAlerts, useAlertTarget } from './src/alerts';

// Expo Go doesn't report edge-to-edge layout, so it would reserve the system bars twice.
const expoGoInsets = isRunningInExpoGo() ? { statusBarTranslucent: true, navigationBarTranslucent: true } : {};

export type MobileRoutes = {
  Conversations: undefined;
  Chat: { title: string; existing: boolean; sessionId: string };
  Connection: { scan: boolean } | undefined;
};

const Stack = createNativeStackNavigator<MobileRoutes>();

function Workspace() {
  const isDark = useColorScheme() === 'dark';
  const colors = isDark ? dark : light;
  const [pairing, setPairing] = useState<Pairing | null>();
  const storageReady = pairing !== undefined;
  const connection = pairing?.connection ?? null;
  const scope = pairing?.scope ?? '';
  const [storageError, setStorageError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const navigationRef = useNavigationContainerRef<MobileRoutes>();
  const [navReady, setNavReady] = useState(false);
  const hermes = useHermes(connection, attempt, scope);
  const notification = useAlertTarget(scope, storageReady && navReady);
  const baseTheme = isDark ? DarkTheme : DefaultTheme;
  const theme = {
    ...baseTheme,
    colors: {
      ...baseTheme.colors, primary: colors.accent, background: colors.background, card: colors.background,
      text: colors.text, border: colors.separator, notification: colors.danger,
    },
  };

  useEffect(() => {
    let live = true;
    void loadPairing().then(saved => {
      if (live) setPairing(saved);
    }).catch(() => {
      if (!live) return;
      setStorageError('Could not restore the saved gateway. Pair this phone again.');
      setPairing(null);
    });
    return () => { live = false; };
  }, []);

  async function saveConnection(next: Connection | null) {
    // Commit the credential before discarding anything belonging to the old pairing.
    const saved = await savePairing(next, pairing);
    setStorageError('');
    setPairing(saved);
    if (!scope || scope === saved?.scope) return;
    try {
      hermes.drafts.dispose();
    } catch {
      Alert.alert('Could not remove old drafts', 'The old draft files may still be on this phone.');
    }
    try {
      await forgetAlerts(scope);
    } catch {
      Alert.alert('Could not clear old notifications', 'Dismiss any remaining Hermes notifications on this phone.');
    }
  }

  function showChat(navigation: NativeStackNavigationProp<MobileRoutes, 'Conversations'>, session: Session | null) {
    hermes.choose(session);
    navigation.navigate('Chat', { title: session?.title || 'New conversation', existing: Boolean(session), sessionId: session?.session_id ?? '' });
  }

  useEffect(() => {
    const id = notification.target;
    if (!id || !connection || hermes.busy) return;
    const session = hermes.conversations.sessions.find(item => item.session_id === id || item.resolved_id === id)
      ?? { session_id: id, title: 'Conversation' };
    hermes.choose(session);
    navigationRef.resetRoot({ index: 1, routes: [
      { name: 'Conversations' },
      { name: 'Chat', params: { sessionId: session.session_id, title: session.title, existing: true } },
    ] });
    notification.clear();
  }, [notification.target, hermes.busy, connection]);

  const retry = () => setAttempt(previous => previous + 1);

  return <ColorContext.Provider value={colors}>
    <StatusBar style={isDark ? 'light' : 'dark'} />
    <NavigationContainer theme={theme} ref={navigationRef} onReady={() => setNavReady(true)}>
      <Stack.Navigator screenOptions={{
        headerTintColor: colors.text,
        headerStyle: { backgroundColor: colors.background },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.background },
        headerTitleAlign: 'left',
      }}>
        <Stack.Screen name="Conversations" options={({ navigation }) => ({
          headerShown: Boolean(connection),
          title: 'Hermes',
          headerStyle: { backgroundColor: colors.grouped },
          headerLargeTitle: true,
          headerLargeTitleShadowVisible: false,
          headerLeft: () => <View style={styles.headerIcon}><RuneIcon size={30} /></View>,
          headerRight: () => <View style={styles.toolbar}>
            <View>
              <IconButton name="settings-outline" label="Gateway settings" disabled={!storageReady}
                onPress={() => navigation.navigate('Connection')} />
              {hermes.status === 'online' && <View pointerEvents="none" style={[styles.onlineDot, { backgroundColor: colors.good, borderColor: colors.background }]} />}
            </View>
            <IconButton name="create-outline" label="New conversation" disabled={hermes.status !== 'online' || hermes.busy}
              onPress={() => showChat(navigation, null)} />
          </View>,
        })}>
          {({ navigation }) => <ConversationsScreen key={scope} hermes={hermes.conversations} connection={connection} storageReady={storageReady}
            storageError={storageError} openSettings={(scan = false) => navigation.navigate('Connection', { scan })}
            openChat={session => showChat(navigation, session)} retry={retry} />}
        </Stack.Screen>
        <Stack.Screen name="Chat" options={({ route }) => ({
          title: route.params.title,
          headerBackButtonDisplayMode: 'minimal',
        })}>
          {props => <ChatScreen {...props} hermes={hermes.conversation} retry={retry} />}
        </Stack.Screen>
        <Stack.Screen name="Connection" options={{ title: connection ? 'Gateway' : 'Pair a phone', presentation: 'modal' }}>
          {({ navigation, route }) => <ConnectionScreen hasDrafts={hermes.drafts.hasDrafts()} alerts={hermes.alerts} startScan={route.params?.scan} connection={connection} status={hermes.status} saveConnection={saveConnection}
            navigation={navigation} />}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
  </ColorContext.Provider>;
}

export default function App() {
  return <SafeAreaProvider style={styles.root}>
    <KeyboardProvider preload={false} {...expoGoInsets}>
      <Workspace />
    </KeyboardProvider>
  </SafeAreaProvider>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  headerIcon: { marginEnd: 10 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  onlineDot: { position: 'absolute', right: 7, top: 7, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});
