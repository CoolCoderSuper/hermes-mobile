import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator, AccessibilityInfo, Image, Platform, ScrollView, StyleSheet,
  Text, TextInput, ToastAndroid, View,
} from 'react-native';
import type { NativeScrollEvent } from 'react-native';
import { KeyboardChatScrollView, KeyboardStickyView } from 'react-native-keyboard-controller';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileRoutes } from '../App';
import type { ServerRequest } from './gateway';
import { feedback } from './haptics';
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
  const [nearBottom, setNearBottom] = useState(true);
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
  const { setReading } = hermes;
  useEffect(() => {
    if (!focused || !nearBottom || !chat || hermes.attaching || hermes.threadError || !online) return;
    setReading(route.params.sessionId || chat.storedId);
    return () => setReading(null);
  }, [focused, nearBottom, chat?.storedId, route.params.sessionId, hermes.attaching, hermes.threadError, online, setReading]);
  const { setVisibleThread } = hermes;
  useLayoutEffect(() => {
    if (!focused) return;
    setVisibleThread(visibleId);
    return () => setVisibleThread(null);
  }, [setVisibleThread, visibleId, focused]);

  useLayoutEffect(() => {
    navigation.setOptions({ title });
  }, [navigation, title]);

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
    setNearBottom(true);
    transcript.current?.scrollToEnd({ animated });
  }

  function trackScroll({ contentSize, layoutMeasurement, contentOffset }: NativeScrollEvent) {
    viewport.current = { height: contentSize.height, offset: contentOffset.y };
    if (!userScrolling.current) return;
    const closeToEnd = contentSize.height - layoutMeasurement.height - contentOffset.y < 90;
    follow.current = closeToEnd;
    setNearBottom(closeToEnd);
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
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.root, { backgroundColor: colors.background }]}>
    <KeyboardChatScrollView ref={transcript} style={styles.root}
      offset={bottom} keyboardLiftBehavior="whenAtEnd"
      contentContainerStyle={[styles.transcript, !visible && styles.emptyTranscript]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      onLayout={keepLatest}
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
      {messages.length > limit && <ActionButton label="Show earlier messages" quiet onPress={() => {
        prepend.current = viewport.current;
        userScrolling.current = false;
        follow.current = false;
        setLimit(previous => previous + 60);
      }} />}
      <Transcript messages={messages} limit={limit} copy={copy} />
      {!!chat && !!(chat.stream || chat.running) && <View style={styles.reply}>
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
      {visible && !nearBottom && <View style={[styles.jump, { backgroundColor: colors.surface, borderColor: colors.separator }]}>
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
  </SafeAreaView>;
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
