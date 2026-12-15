import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Markdown } from './Markdown';
import { messageDate } from './transcriptRows';
import type { transcriptRows, WorkRow } from './transcriptRows';
import { Icon, IconButton, SelectableText, useColors } from './ui';

type Props = {
  messages: ReturnType<typeof transcriptRows>;
  limit: number;
  onPosition?: (key: string | number, y: number) => void;
  selected?: string | number;
  highlight?: string;
  copy: (text: string) => void;
};

// Keep editing the composer and streaming a reply from re-rendering the entire history.
export const Transcript = memo(function Transcript({ messages, limit, copy, selected, highlight, onPosition }: Props) {
  const colors = useColors();
  return messages.slice(-limit).map(message => {
    if (message.role === 'work') return <WorkActivity key={message.key} entries={message.entries} duration={message.duration} />;
    const isUser = message.role === 'user';
    const active = selected === message.key;
    return <View key={message.key} onLayout={event => onPosition?.(message.key, event.nativeEvent.layout.y)}
      style={[isUser ? styles.userMessage : styles.reply, active && { borderLeftWidth: 3, borderColor: colors.accent, paddingLeft: 6 }]}>
      {message.kind === 'steer' && <Text style={{ color: colors.secondary }}>Steering</Text>}
      <View style={isUser ? [styles.userBubble, { backgroundColor: colors.tint }] : undefined}>
        <Markdown text={message.text} copy={copy} highlight={active ? highlight : undefined} />
      </View>
      <View style={[styles.metadata, isUser && styles.userMetadata]}>
        <MessageTime timestamp={message.timestamp} />
        <IconButton name="copy-outline" size={16} label={isUser ? 'Copy message' : 'Copy reply'} onPress={() => void copy(message.text)} />
      </View>
    </View>;
  });
});

export function MessageTime({ timestamp }: { timestamp?: number | string | null }) {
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
