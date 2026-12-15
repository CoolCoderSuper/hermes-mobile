import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator, AccessibilityInfo, AppState, Image, Keyboard, Platform, ScrollView, StyleSheet,
  Text, TextInput, ToastAndroid, View,
} from 'react-native';
import type { NativeScrollEvent } from 'react-native';
import { KeyboardChatScrollView, KeyboardStickyView } from 'react-native-keyboard-controller';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileRoutes } from '../App';
import type { ServerRequest } from './gateway';
import { feedback } from './haptics';
import { destination } from './chatDetails';
import { DeliveryConnection } from './Delivery';
import { NavigationSheet } from './NavigationSheet';
import { Tasks } from './Tasks';
import { Composer } from './Composer';
import { Markdown } from './Markdown';
import { MessageTime, Transcript } from './Transcript';
import { transcriptRows } from './transcriptRows';
import { ActionButton, IconButton, useColors } from './ui';
import type { Conversation } from './useHermes';

type ResponseProps = {
  request: ServerRequest;
  respond: (result: Record<string, unknown>) => void;
  online: boolean;
};

type Props = NativeStackScreenProps<MobileRoutes, 'Chat'> & {
  hermes: Conversation;
  retry: () => void;
};

function Approval({ request, respond, online }: ResponseProps) {
  const colors = useColors();
  const { command, description, path, access, host, risk, choices, kind } = request.params;
  const labels: Record<string, string> = { once: 'Allow once', session: 'Allow for session', deny: 'Deny' };
  const target = kind === 'access' ? path : kind === 'network' ? host : command ?? path ?? host;
  const canApprove = typeof target === 'string' && target.trim().length > 0;
  const mode = access === 'read_write' ? 'Read and write' : access === 'read' ? 'Read only' : access;
  const detail = [command, path, host, mode, description, risk]
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
  return <View style={[styles.request, { backgroundColor: colors.grouped }]}>
    <Text style={[styles.requestTitle, { color: colors.text }]}>Approval requested</Text>
    {detail.map((item, index) => <Text key={index} selectable style={[styles.body, { color: colors.text }]}>{item}</Text>)}
    {!canApprove && <Text style={[styles.body, { color: colors.secondary }]}>Review this request in Hermes Desktop.</Text>}
    <View style={styles.actions}>
      {Array.isArray(choices) && choices.filter((choice): choice is string =>
        typeof choice === 'string' && Object.hasOwn(labels, choice) && (canApprove || choice === 'deny')
      ).map(choice => <ActionButton key={choice} label={labels[choice]} disabled={!online} quiet={choice === 'deny'}
        onPress={() => respond({ choice })} />)}
    </View>
  </View>;
}

type Question = { qid: string; question: string; choices?: string[] };

function isSingleChoice(value: unknown): value is Question {
  if (!value || typeof value !== 'object') return false;
  const { qid, question, choices, multi_select } = value as Record<string, unknown>;
  return !multi_select && typeof qid === 'string' && !!qid && !Object.hasOwn(Object.prototype, qid) && typeof question === 'string' &&
    (choices == null || (Array.isArray(choices) && choices.every(choice => typeof choice === 'string')));
}

function Clarification({ request, respond, online }: ResponseProps) {
  const colors = useColors();
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const initial = Object.entries(request.params.answers ?? {});
    return Object.fromEntries(initial.filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  });
  const questions = request.params.questions;
  if (!Array.isArray(questions) || !questions.length || !questions.every(isSingleChoice)) {
    return <Text style={[styles.body, { color: colors.secondary }]}>Respond to this clarification in Hermes Desktop.</Text>;
  }
  return <View style={[styles.request, { backgroundColor: colors.grouped }]}>
    <Text style={[styles.requestTitle, { color: colors.text }]}>Hermes has a question</Text>
    {questions.map(({ qid, question, choices }) => <View key={qid} style={styles.question}>
      <Text style={[styles.body, { color: colors.text }]}>{question}</Text>
      {!!choices?.length && <View style={styles.actions}>{choices.map(choice => <ActionButton key={choice} label={choice}
        quiet={answers[qid] !== choice} onPress={() => setAnswers(previous => ({ ...previous, [qid]: choice }))} />)}</View>}
      <TextInput accessibilityLabel={question} placeholder={choices?.length ? 'Or type an answer' : 'Your answer'}
        placeholderTextColor={colors.secondary} value={answers[qid] ?? ''}
        onChangeText={text => setAnswers(previous => ({ ...previous, [qid]: text }))}
        style={[styles.answerField, { color: colors.text, backgroundColor: colors.surface }]} />
    </View>)}
    <View style={styles.actions}>
      <ActionButton label="Answer" disabled={!online || !questions.every(({ qid }) => answers[qid]?.trim())}
        onPress={() => respond({ answers, outcome: 'submitted' })} />
      <ActionButton label="Skip" quiet disabled={!online} onPress={() => respond({ outcome: 'cancelled' })} />
    </View>
  </View>;
}

export function ChatScreen({ navigation, route, hermes, retry }: Props) {
  const colors = useColors();
  const { bottom } = useSafeAreaInsets();
  const [limit, setLimit] = useState(60);
  const [nearBottom, setNearBottom] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [sheet, setSheet] = useState<'find' | 'tasks'>();
  const [match, setMatch] = useState<{ index: number; query: string; hits: number[] }>();
  const [end, setEnd] = useState<number>();
  const positions = useRef(new Map<string | number, number>());
  const pendingJump = useRef<string | number | undefined>(undefined);
  const layoutHeight = useRef(0);
  const reachedEnd = useRef(false);
  const [copied, setCopied] = useState(false);
  const transcript = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  const userScrolling = useRef(false);
  const frame = useRef(0);
  const viewport = useRef({ height: 0, offset: 0 });
  const prepend = useRef<{ height: number; offset: number } | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chat = hermes.chat;
  const visible = chat ?? hermes.preview;
  const online = hermes.status === 'online';
  const title = visible?.title || route.params.title;
  const messages = useMemo(() => transcriptRows(visible?.messages ?? []), [visible?.messages]);

  const visibleId = chat?.storedId || route.params.sessionId;
  const focused = useIsFocused();
  const { read, setReading } = hermes;
  useLayoutEffect(() => {
    if (focused && active && nearBottom && !sheet && !match && end === undefined && online && chat && !hermes.threadError) {
      setReading(chat.storedId);
      return () => setReading();
    }
  }, [setReading, focused, active, nearBottom, sheet, match, end, online, chat?.storedId, hermes.threadError]);
  const windowRows = useMemo(() => end === undefined ? messages : messages.slice(0, end), [messages, end]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setActive(state === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!focused || !active || !nearBottom || !chat || !messages.length || sheet || match || end !== undefined ||
        hermes.attaching || hermes.threadError || !online) return;
    let current = true;
    const timer = setTimeout(() => {
      if (reachedEnd.current) void read(chat.storedId, () => current && reachedEnd.current && AppState.currentState === 'active');
    }, 350);
    return () => { current = false; clearTimeout(timer); };
  }, [focused, active, nearBottom, chat?.storedId, messages, sheet, match, end, hermes.attaching, hermes.threadError, online, read]);
  const { setVisibleThread } = hermes;
  useLayoutEffect(() => {
    if (!focused) return;
    setVisibleThread(visibleId);
    return () => setVisibleThread(null);
  }, [setVisibleThread, visibleId, focused]);

  const source = chat && destination(chat.source);
  useLayoutEffect(() => {
    navigation.setOptions({
      title: source ? source + ' · ' + title : title,
      headerRight: () => <View style={{ flexDirection: 'row' }}>
        {!!messages.length && <IconButton name="search" label="Find in chat or jump to turn"
          onPress={() => { Keyboard.dismiss(); setSheet('find'); }} />}
        {!!chat && online && <IconButton name="layers-outline" label="Tasks and subagent chats"
          onPress={() => { Keyboard.dismiss(); setSheet('tasks'); }} />}
      </View>,
    });
  }, [navigation, title, source, !!chat, online, !!messages.length]);

  const position = useCallback((key: string | number, y: number) => {
    positions.current.set(key, y);
    if (pendingJump.current === key) {
      pendingJump.current = undefined;
      transcript.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
    }
  }, []);

  function jump(index: number, query: string, hits: number[]) {
    const row = messages[index];
    if (!row) return;
    setSheet(undefined);
    follow.current = false;
    userScrolling.current = false;
    reachedEnd.current = false;
    setNearBottom(false);
    setMatch({ index, query, hits });
    const boundary = index < messages.length - 60 ? index + 45 : undefined;
    if (boundary !== end || limit !== 60) positions.current.clear();
    setEnd(boundary);
    setLimit(60);
    pendingJump.current = row.key;
    const y = positions.current.get(row.key);
    if (y !== undefined) position(row.key, y);
  }

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    clearTimeout(copyTimer.current);
  }, []);

  function keepLatest() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (follow.current) transcript.current?.scrollToEnd({ animated: false });
    });
  }

  function jumpToLatest(animated: boolean) {
    userScrolling.current = false;
    follow.current = true;
    setMatch(undefined);
    setEnd(undefined);
    pendingJump.current = undefined;
    setLimit(60);
    keepLatest();
    transcript.current?.scrollToEnd({ animated });
  }

  function trackScroll({ contentSize, layoutMeasurement, contentOffset }: NativeScrollEvent) {
    viewport.current = { height: contentSize.height, offset: contentOffset.y };
    layoutHeight.current = layoutMeasurement.height;
    reachedEnd.current = contentSize.height - layoutMeasurement.height - contentOffset.y <= 5;
    setNearBottom(reachedEnd.current);
    if (!userScrolling.current) return;
    const closeToEnd = contentSize.height - layoutMeasurement.height - contentOffset.y < 90;
    follow.current = closeToEnd;
  }

  const copy = useCallback(async (text: string) => {
    if (!await Clipboard.setStringAsync(text).catch(() => false)) return;
    feedback();
    if (Platform.OS === 'android') {
      ToastAndroid.show('Copied', ToastAndroid.SHORT);
    } else {
      setCopied(true);
      AccessibilityInfo.announceForAccessibility('Copied');
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1600);
    }
  }, []);

  const error = hermes.error || hermes.threadError || hermes.connectionError;
  const reconnecting = !error && !online && visible;
  const errorAction = hermes.error ? hermes.dismissError : online ? hermes.retryThread : retry;
  return <DeliveryConnection.Provider value={hermes.connection}><SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.root, { backgroundColor: colors.background }]}>
    {match && <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, backgroundColor: colors.grouped }}>
      <Text numberOfLines={1} style={{ flex: 1, color: colors.text }}>{match.query || 'Turn'} · {match.hits.indexOf(match.index) + 1} of {match.hits.length}</Text>
      {[-1, 1].map(direction => <IconButton key={direction} label={direction < 0 ? 'Previous match' : 'Next match'}
        name={direction < 0 ? 'chevron-up' : 'chevron-down'} onPress={() => {
          const n = match.hits.length;
          jump(match.hits[(match.hits.indexOf(match.index) + n + direction) % n], match.query, match.hits);
        }} />)}
      <IconButton name="close" label="Close match controls" onPress={() => setMatch(undefined)} />
    </View>}
    <KeyboardChatScrollView ref={transcript} style={styles.root}
      offset={bottom} keyboardLiftBehavior="whenAtEnd"
      contentContainerStyle={[styles.transcript, !visible && styles.emptyTranscript]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      onLayout={event => {
        layoutHeight.current = event.nativeEvent.layout.height;
        if (viewport.current.height && viewport.current.height <= layoutHeight.current) {
          reachedEnd.current = true;
          setNearBottom(true);
        }
        keepLatest();
      }}
      onScrollBeginDrag={() => {
        userScrolling.current = true;
        follow.current = false;
      }}
      onScrollEndDrag={({ nativeEvent }) => {
        trackScroll(nativeEvent);
        if (!nativeEvent.velocity?.y) userScrolling.current = false;
      }}
      onMomentumScrollEnd={() => { userScrolling.current = false; }}
      scrollEventThrottle={32}
      onScroll={({ nativeEvent }) => trackScroll(nativeEvent)}
      onContentSizeChange={(_, height) => {
        const previous = prepend.current;
        viewport.current.height = height;
        reachedEnd.current = layoutHeight.current > 0 && height - layoutHeight.current - viewport.current.offset <= 5;
        setNearBottom(reachedEnd.current);
        if (previous) {
          prepend.current = null;
          transcript.current?.scrollTo({ y: Math.max(0, previous.offset + height - previous.height), animated: false });
        } else {
          keepLatest();
        }
      }}>
      {!visible && (route.params.existing && (hermes.attaching || hermes.status === 'connecting')
        ? <View style={styles.emptyState}><ActivityIndicator color={colors.accent} />
          <Text style={{ color: colors.secondary }}>Opening conversation…</Text></View>
        : !route.params.existing && <Image source={require('../assets/hermes-welcome.png')}
            resizeMode="contain" accessible={false} style={[styles.welcome, { tintColor: colors.text }]} />)}
      {windowRows.length > limit && <ActionButton label="Show earlier messages" quiet onPress={() => {
        prepend.current = viewport.current;
        userScrolling.current = false;
        follow.current = false;
        setLimit(previous => previous + 60);
      }} />}
      <Transcript key={end ?? 'latest'} messages={windowRows} limit={limit} copy={copy} onPosition={position}
        selected={match && messages[match.index]?.key} highlight={match?.query} />
      {end !== undefined && <ActionButton label="Show newer messages" quiet onPress={() => {
        setLimit(n => n + 60);
        setEnd(end + 60 >= messages.length ? undefined : end + 60);
      }} />}
      {end === undefined && !!chat && !!(chat.stream || chat.running) && <View style={styles.reply}>
        {!!chat.stream && <Markdown text={chat.stream} copy={copy} />}
        {chat.running && <View style={styles.replyLabel}>
          <ActivityIndicator color={colors.accent} size="small" />
          <Text accessibilityLiveRegion="polite" style={{ color: colors.secondary }}>
            {chat.activity || (chat.stream ? 'Responding…' : 'Thinking…')}
          </Text>
        </View>}
        <MessageTime timestamp={chat.replyStartedAt} />
      </View>}
      {chat?.requests.map(request => {
        const props = { request, online, respond: (result: Record<string, unknown>) => hermes.respond(request.id, result) };
        if (request.method === 'approval') return <Approval key={request.id} {...props} />;
        if (request.method === 'clarify') return <Clarification key={request.id} {...props} />;
        return <Text key={request.id} style={[styles.body, { color: colors.secondary }]}>Respond to this request in Hermes Desktop.</Text>;
      })}
    </KeyboardChatScrollView>
    <KeyboardStickyView offset={{ opened: bottom }} style={{ backgroundColor: colors.background }}>
      {visible && (!nearBottom || end !== undefined || match) && <View style={[styles.jump, { backgroundColor: colors.surface, borderColor: colors.separator }]}>
        <IconButton name="arrow-down" label="Jump to latest" onPress={() => jumpToLatest(true)} />
      </View>}
      {copied && <Text style={[styles.copied, { color: colors.text, backgroundColor: colors.grouped }]}>Copied</Text>}
      {!!reconnecting && <Text accessibilityLiveRegion="polite" style={[styles.copied, { color: colors.secondary }]}>Reconnecting…</Text>}
      {!!error && <View style={[styles.notice, { borderColor: colors.separator }]}>
        <Text accessibilityLiveRegion="polite" style={[styles.noticeText, { color: colors.danger }]}>
          {error}
        </Text>
        <IconButton name={hermes.error ? 'close' : 'refresh'}
          label={hermes.error ? 'Dismiss error' : online ? 'Retry opening conversation' : 'Reconnect'} onPress={errorAction} />
      </View>}
      <Composer hermes={hermes.composer} sessionId={route.params.sessionId} existing={route.params.existing}
        onCompose={() => { jumpToLatest(false); keepLatest(); }} />
    </KeyboardStickyView>
    {sheet === 'find' && <NavigationSheet rows={messages} close={() => setSheet(undefined)} jump={jump} />}
    {sheet === 'tasks' && chat && hermes.client && <Tasks key={chat.id} client={hermes.client} session={chat.id}
      agents={chat.agents} onRoster={hermes.onRoster} copy={copy} close={() => setSheet(undefined)} />}
  </SafeAreaView></DeliveryConnection.Provider>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  transcript: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 22, paddingBottom: 20, gap: 20 },
  emptyTranscript: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  emptyState: { alignItems: 'center', gap: 11 },
  welcome: { width: '65%', maxWidth: 250, height: 200, maxHeight: '88%', opacity: 0.18 },
  reply: { gap: 8 },
  replyLabel: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  body: { fontSize: 16, lineHeight: 24 },
  copied: { alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14, marginBottom: 5 },
  jump: { position: 'absolute', alignSelf: 'center', bottom: '100%', marginBottom: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 24 },
  notice: { flexDirection: 'row', alignItems: 'center', paddingLeft: 15, paddingRight: 8, gap: 6, borderTopWidth: StyleSheet.hairlineWidth },
  noticeText: { flex: 1, fontSize: 14, paddingVertical: 8 },
  request: { padding: 14, borderRadius: 14, gap: 9 },
  requestTitle: { fontWeight: '600', fontSize: 16 },
  question: { gap: 8 },
  answerField: { minHeight: 44, borderRadius: 9, paddingHorizontal: 10, fontSize: 16 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
