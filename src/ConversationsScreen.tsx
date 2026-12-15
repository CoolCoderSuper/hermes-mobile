import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import type { DraftStore } from './draftStore';
import {
  ActivityIndicator, Alert, AppState, Platform, Pressable, SectionList, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Connection, Session } from './gateway';
import { plainText } from './markdownText';
import { sessionKey } from './sessionPicker';
import { ActionButton, Icon, IconButton, RuneIcon, useColors } from './ui';
import type { IconName } from './ui';
import type { Conversations } from './useHermes';

type Props = {
  hermes: Conversations;
  connection: Connection | null;
  storageReady: boolean;
  storageError: string;
  openSettings: (scan?: boolean) => void;
  openChat: (session: Session | null) => void;
  retry: () => void;
};

function displayDate(session: Session) {
  const timestamp = session.last_active_at ?? session.started_at;
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const sourceIcons = new Map<string, [string, IconName]>([
  ['desktop', ['Desktop', 'desktop-outline']],
  ['local', ['Local', 'desktop-outline']],
  ['mobile', ['Mobile', 'phone-portrait-outline']],
  ['cli', ['CLI', 'terminal-outline']],
  ['tui', ['TUI', 'terminal-outline']],
  ['acp', ['ACP', 'terminal-outline']],
  ['discord', ['Discord', 'logo-discord']],
  ['slack', ['Slack', 'logo-slack']],
  ['whatsapp', ['WhatsApp', 'logo-whatsapp']],
  ['telegram', ['Telegram', 'paper-plane']],
  ['bluebubbles', ['iMessage', 'chatbubble']],
  ['photon', ['iMessage', 'chatbubble']],
  ['sms', ['SMS', 'chatbubble-ellipses-outline']],
  ['signal', ['Signal', 'chatbubble-ellipses-outline']],
  ['matrix', ['Matrix', 'grid-outline']],
  ['teams', ['Microsoft Teams', 'logo-microsoft']],
  ['mattermost', ['Mattermost', 'chatbubbles-outline']],
  ['weixin', ['WeChat', 'chatbubbles']],
  ['wecom', ['WeCom', 'chatbubbles']],
  ['qqbot', ['QQ', 'chatbubbles-outline']],
  ['dingtalk', ['DingTalk', 'chatbubbles-outline']],
  ['homeassistant', ['Home Assistant', 'home-outline']],
]);

function sessionSource(session: Session): [string, IconName] {
  const source = session.source?.trim().toLowerCase();
  const origin = source === 'local' ? session.created_source?.trim().toLowerCase() || source : source;
  if (!origin) return ['', 'chatbubble-outline'];
  const key = origin === 'gui' || origin === 'app' ? 'desktop' : origin;
  return sourceIcons.get(key) ?? [key.replace(/[_-]+/g, ' ').replace(/^./, letter => letter.toUpperCase()), 'chatbubble-outline'];
}

function SessionRow({ session, drafts, unread, onPress, onOptions, disabled }: {
  session: Session; drafts: DraftStore; unread: boolean; onPress: () => void; onOptions?: () => void; disabled: boolean;
}) {
  const colors = useColors();
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(session.session_id));
  const unsent = draft.text.trim() || (draft.attachments[0]?.name || (draft.attachments.length ? 'Photo' : ''));
  const title = session.title || session.preview || 'Untitled conversation';
  const preview = session.last_reply || (session.preview !== title ? session.preview : null);
  const [source, sourceIcon] = sessionSource(session);
  const accessibilityLabel = [title, source, unread ? 'unread' : '', unsent ? 'draft' : '', session.running ? 'running' : '', session.pinned ? 'pinned' : ''].filter(Boolean).join(', ');
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    disabled={disabled} onPress={onPress} onLongPress={onOptions}
    accessibilityHint={onOptions ? 'Hold for pin and read options' : undefined} android_ripple={{ color: colors.pressed }}
    style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.pressed }]}>
    <View style={[styles.rowIcon, { backgroundColor: session.running ? colors.tint : colors.surface }]}>
      <Icon name={sourceIcon} size={18} color={source === 'Discord' ? colors.discord : colors.secondary} />
    </View>
    {session.pinned && <Icon name="pin-outline" size={14} color={colors.secondary} />}
    <View style={styles.rowContent}>
      <Text numberOfLines={1} style={[styles.rowTitle, { color: colors.text }, unread && styles.unreadTitle]}>{title}</Text>
      {!!(unsent || preview) && <Text numberOfLines={1} style={[styles.preview, { color: colors.secondary }]}>
        {!!unsent && <Text style={{ color: colors.accent, fontWeight: '600' }}>Draft · </Text>}{unsent || plainText(preview || '')}
      </Text>}
    </View>
    <Text style={[styles.rowMeta, { color: session.running ? colors.good : colors.secondary }]}>
      {session.running ? 'Running' : displayDate(session)}
    </Text>
    {unread ? <View style={[styles.unreadDot, { backgroundColor: colors.accent }]} />
      : <Icon name="chevron-forward" size={15} color={colors.secondary} />}
  </Pressable>;
}

export function ConversationsScreen({ hermes, connection, storageReady, storageError, openSettings, openChat, retry }: Props) {
  const colors = useColors();
  const [filter, setFilter] = useState<'All' | 'Unread' | 'Running'>('All');
  const [search, setSearch] = useState('');
  const query = useRef('');
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { refresh } = hermes;

  useFocusEffect(useCallback(() => {
    // Blurring cancels the debounce. Always resume with the text still in the field.
    void refresh({ search: query.current });
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    // Other clients' replies are not always broadcast to unsubscribed sessions.
    const poll = setInterval(() => {
      if (AppState.currentState === 'active') void refresh({ quiet: true });
    }, 30_000);
    return () => {
      clearTimeout(searchTimer.current);
      clearInterval(poll);
      sub.remove();
    };
  }, [refresh]));

  function changeSearch(value: string) {
    query.current = value;
    setSearch(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => void refresh({ search: value }), 250);
  }

  const online = hermes.status === 'online';
  const connecting = !storageReady || hermes.status === 'connecting';
  const showList = online || hermes.sessions.length > 0;
  const host = connection && new URL(connection.url).host;
  if (!connection) return <SafeAreaView style={[styles.welcome, { backgroundColor: colors.background }]}>
    <View style={styles.hero}>
      <RuneIcon size={86} />
      <Text style={[styles.welcomeTitle, { color: colors.text }]}>Hermes Mobile</Text>
      <Text style={[styles.welcomeText, { color: colors.secondary }]}>Open Hermes Mobile on your PC to pick up your conversations here.</Text>
    </View>
    <View style={styles.offlineActions}>
      {!!storageError && <Text style={{ color: colors.danger }}>{storageError}</Text>}
      {!storageReady ? <ActivityIndicator color={colors.accent} /> : <>
        {Platform.OS !== 'web' && <ActionButton label="Scan QR code" icon="scan-outline" onPress={() => openSettings(true)} />}
        <ActionButton label="Connection options" quiet onPress={() => openSettings()} />
      </>}
    </View>
  </SafeAreaView>;

  const unread = hermes.sessions.filter(session => session.unread);
  const running = hermes.sessions.filter(session => session.running);
  const data = filter === 'Running' ? running : filter === 'Unread' ? unread : hermes.sessions;
  const sections = [{ title: '', data }];
  function options(item: Session) {
    Alert.alert(item.title || 'Conversation', undefined, [
      { text: item.unread ? 'Mark read' : 'Mark unread', onPress: () => hermes.sidebar.flag(item, 'unread') },
      { text: item.pinned ? 'Unpin' : 'Pin', onPress: () => hermes.sidebar.flag(item, 'pinned') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  return <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.root, { backgroundColor: colors.grouped }]}>
    {showList ? <>
      <View style={styles.controls}>
        <View style={[styles.search, { backgroundColor: colors.surface }]}>
          <Icon name="search" size={19} color={colors.secondary} />
          <TextInput accessibilityLabel="Search conversations" placeholder="Search conversations"
            placeholderTextColor={colors.secondary} style={[styles.searchInput, { color: colors.text }]}
            autoCorrect={false} autoCapitalize="none" returnKeyType="search" maxLength={200}
            value={search} onChangeText={changeSearch} />
          {!!search && <IconButton name="close-circle" label="Clear search" onPress={() => changeSearch('')} />}
        </View>
        <View style={{ flexDirection: 'row', gap: 6, paddingVertical: 6 }}>
          {(['All', 'Unread', 'Running'] as const).map(label => {
            const selected = filter === label;
            const count = label === 'Running' ? running.length : label === 'Unread' ? unread.length : 0;
            return <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
              onPress={() => setFilter(label)} style={{ paddingHorizontal: 14, minHeight: 42, justifyContent: 'center',
                borderRadius: 16, backgroundColor: selected ? colors.tint : undefined }}>
              <Text style={{ color: selected ? colors.accent : colors.secondary, fontWeight: '600' }}>
                {label}{count ? '  ' + count : ''}
              </Text>
            </Pressable>;
          })}
        </View>
        {!!hermes.sidebar.warning && <Text style={{ color: colors.warning }}>{hermes.sidebar.warning}</Text>}
      </View>
      <SectionList sections={sections} keyExtractor={sessionKey}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="automatic" style={styles.root}
        refreshing={hermes.listBusy && !search} onRefresh={() => void refresh({ search })}
        renderSectionHeader={({ section }) => section.title ? <Text accessibilityRole="header"
          style={[styles.section, { color: colors.secondary }]}>{section.title}</Text> : null}
        renderItem={({ item }) => <SessionRow session={item} drafts={hermes.drafts}
          unread={!!item.unread} onOptions={hermes.sidebar.canEdit(item) ? () => options(item) : undefined} onPress={() => openChat(item)} disabled={hermes.busy} />}
        ItemSeparatorComponent={() => <View style={[styles.separator, { backgroundColor: colors.separator }]} />}
        ListEmptyComponent={hermes.listBusy || hermes.listError ? undefined : <View style={styles.emptyList}>
          <Text style={[styles.title, { color: colors.text }]}>{search.trim() ? 'No results' : filter === 'All' ? 'No conversations yet' : 'No ' + filter.toLowerCase() + ' conversations'}</Text>
          {filter === 'All' && !search.trim() && <ActionButton label="New conversation" icon="create-outline" onPress={() => openChat(null)} />}
        </View>}
        ListFooterComponent={online && hermes.cursor ? <View style={styles.footer}>
          <ActionButton label="Load older conversations" quiet disabled={hermes.listBusy}
            onPress={() => { if (hermes.cursor) void refresh({ after: hermes.cursor, search }); }} />
        </View> : undefined}
      />
      {(hermes.listError || !online) && <View style={styles.inlineError}>
        <Text style={{ color: colors.secondary }} accessibilityLiveRegion="polite">
          {online ? hermes.listError : connecting ? 'Reconnecting…' : 'Gateway offline'}
        </Text>
        {!connecting && <ActionButton label={online ? 'Retry conversations' : 'Reconnect'} quiet
          onPress={online ? () => void refresh({ search }) : retry} />}
      </View>}
    </> : <View style={styles.offline}>
      <RuneIcon size={58} />
      <Text style={[styles.title, { color: colors.text }]}>{connecting ? 'Connecting' : 'Gateway offline'}</Text>
      <Text style={[styles.detail, { color: colors.secondary }]}>
        {host}
      </Text>
      {(hermes.connectionError || storageError) ? <Text accessibilityLiveRegion="polite"
        style={[styles.detail, { color: colors.danger }]}>{hermes.connectionError || storageError}</Text> : null}
      {connecting ? <ActivityIndicator color={colors.accent} /> : <View style={styles.offlineActions}>
        <ActionButton label="Reconnect" onPress={retry} />
        <ActionButton label="Gateway settings" quiet onPress={() => openSettings()} />
      </View>}
    </View>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  welcome: { flex: 1, paddingHorizontal: 26, paddingBottom: 24 },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  welcomeTitle: { fontSize: 34, fontWeight: '700', letterSpacing: -1.1, marginTop: 10 },
  welcomeText: { fontSize: 17, lineHeight: 25, textAlign: 'center', maxWidth: 310 },
  controls: { paddingHorizontal: 17, paddingTop: 8 },
  search: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 5, borderRadius: 11 },
  searchInput: { flex: 1, minHeight: 44, fontSize: 16, paddingVertical: 9, paddingRight: 8 },
  section: { fontSize: 13, fontWeight: '600', paddingHorizontal: 19, paddingTop: 14, paddingBottom: 7 },
  row: { minHeight: 67, flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 11, paddingHorizontal: 18 },
  rowIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  rowContent: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontSize: 16, fontWeight: '600' },
  unreadTitle: { fontWeight: '800' },
  unreadDot: { width: 9, height: 9, borderRadius: 5, marginHorizontal: 3 },
  preview: { fontSize: 14 },
  rowMeta: { fontSize: 12 },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 65, marginRight: 18 },
  footer: { padding: 17 },
  emptyList: { padding: 24, gap: 16 },
  inlineError: { padding: 12, gap: 6 },
  offline: { flex: 1, gap: 10, paddingHorizontal: 23, justifyContent: 'center', alignItems: 'flex-start', paddingBottom: 56 },
  title: { fontSize: 23, fontWeight: '600' },
  detail: { fontSize: 16, lineHeight: 22 },
  offlineActions: { alignSelf: 'stretch', gap: 10, paddingTop: 12 },
});
