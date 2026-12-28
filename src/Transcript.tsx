import { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Chat } from './chatState';
import type { ThreadController } from './threadController';
import { Markdown } from './Markdown';
import { messageDate } from './transcriptRows';
import type { transcriptRows, WorkRow } from './transcriptRows';
import { Icon, IconButton, SelectableText, useColors } from './ui';

type Props = {
  messages: ReturnType<typeof transcriptRows>;
  limit: number;
  chat?: Chat | null;
  subscribeProgress?: ThreadController['subscribeProgress'];
  onPosition?: (key: string | number, y: number) => void;
  selected?: string | number;
  highlight?: string;
  copy: (text: string) => void;
};

// Keep the last reply in the same React slot through message.complete and
// session.resume, even if the snapshot inserts tool activity ahead of it.
export const Transcript = memo(function Transcript({ messages, limit, chat, subscribeProgress, ...props }: Props) {
  // Let React schedule live text as local state. A new snapshot (including
  // completion or a chat switch) takes precedence over any queued update.
  const [progress, setProgress] = useState<{ base: Chat; latest: Chat }>();
  useEffect(() => {
    setProgress(undefined);
    if (chat && subscribeProgress) {
      return subscribeProgress(chat, latest => setProgress({ base: chat, latest }));
    }
  }, [chat, subscribeProgress]);
  const current = progress && progress.base === chat ? progress.latest : chat;
  const live = current && (current.stream || current.running) ? current : null;
  const last = messages.at(-1);
  const saved = chat && !live && last?.role === 'assistant' ? last : null;
  const history = useMemo(() => messages.slice(-limit, saved ? -1 : undefined), [messages, limit, saved]);
  return <>
    <History messages={history} {...props} />
    {(live || saved) && <MessageView key={chat?.id} message={saved} live={live} {...props} />}
  </>;
});

type RowProps = Omit<Props, 'messages' | 'limit' | 'chat' | 'subscribeProgress'>;

const History = memo(function History({ messages, ...props }: RowProps & Pick<Props, 'messages'>) {
  return messages.map(message => message.role === 'work'
    ? <WorkActivity key={message.key} entries={message.entries} duration={message.duration} />
    : <MessageView key={message.key} message={message} {...props} />);
});

function MessageView({ message, live, copy, selected, highlight, onPosition }: RowProps & {
  message: Exclude<Props['messages'][number], WorkRow> | null;
  live?: Props['chat'];
}) {
  const colors = useColors();
  const isUser = message?.role === 'user';
  const active = message && selected === message.key;
  const text = message?.text ?? live?.stream ?? '';
  return <View onLayout={event => message && onPosition?.(message.key, event.nativeEvent.layout.y)}
    style={[isUser ? styles.userMessage : styles.reply, active && { borderLeftWidth: 3, borderColor: colors.accent, paddingLeft: 6 }]}>
    {message?.kind === 'steer' && <Text style={{ color: colors.secondary }}>Steering</Text>}
    {!!text && <View style={isUser ? [styles.userBubble, { backgroundColor: colors.tint }] : undefined}>
      <Markdown text={text} copy={copy} highlight={active ? highlight : undefined} />
    </View>}
    {live?.running && <View style={styles.replyLabel}>
      <ActivityIndicator color={colors.accent} size="small" />
      <Text accessibilityLiveRegion="polite" style={{ color: colors.secondary }}>
        {live.activity || (text ? 'Responding…' : 'Thinking…')}
      </Text>
    </View>}
    <View style={[styles.metadata, isUser && styles.userMetadata]}>
      <MessageTime timestamp={message?.timestamp ?? live?.replyStartedAt} />
      {message && <IconButton name="copy-outline" size={16} label={isUser ? 'Copy message' : 'Copy reply'} onPress={() => void copy(text)} />}
    </View>
  </View>;
}

function MessageTime({ timestamp }: { timestamp?: number | string | null }) {
  const colors = useColors();
  const date = messageDate(timestamp);
  if (!date) return null;
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = date.toDateString() === new Date().toDateString() ? '' :
    date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
  return <Text style={[styles.time, { color: colors.secondary }]}>{day ? `${day} · ${time}` : time}</Text>;
}

function workLabel(seconds: number) {
  if (seconds <= 0) return 'Worked';
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `Worked for ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  if (minutes > 0) return `Worked for ${minutes}m ${seconds % 60}s`;
  return `Worked for ${seconds}s`;
}

function WorkActivity({ entries, duration }: Pick<WorkRow, 'entries' | 'duration'>) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.work}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => [styles.toggle, pressed && { backgroundColor: colors.pressed }]}>
      <Icon name="pulse-outline" size={16} color={colors.secondary} />
      <Text style={{ color: colors.secondary }}>{workLabel(duration)}</Text>
      <Icon name={expanded ? 'chevron-down' : 'chevron-forward'} size={13} color={colors.secondary} />
    </Pressable>
    {expanded && <View style={[styles.entries, { borderColor: colors.separator }]}>
      {entries.map((entry, index) => <SelectableText key={index} style={[styles.detail, { color: colors.text }]}>
        {entry.text}{entry.context ? `\n${entry.context}` : ''}
      </SelectableText>)}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  reply: { gap: 8 },
  replyLabel: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  body: { fontSize: 16, lineHeight: 24 },
  userMessage: { gap: 1, alignItems: 'flex-end' },
  userBubble: { alignSelf: 'flex-end', maxWidth: '86%', borderRadius: 19, borderBottomRightRadius: 5, paddingVertical: 9, paddingHorizontal: 14 },
  metadata: { flexDirection: 'row', alignItems: 'center', marginTop: -4 },
  userMetadata: { justifyContent: 'flex-end' },
  time: { fontSize: 12 },
  work: { gap: 5 },
  toggle: { alignSelf: 'flex-start', minHeight: 44, borderRadius: 10, paddingHorizontal: 9,
    flexDirection: 'row', alignItems: 'center', gap: 7 },
  entries: { gap: 8, borderLeftWidth: StyleSheet.hairlineWidth, marginLeft: 17, paddingLeft: 12 },
  detail: { fontSize: 14, lineHeight: 20 },
});
