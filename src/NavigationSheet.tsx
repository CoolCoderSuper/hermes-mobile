import { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { plainText } from './markdownText';
import type { transcriptRows } from './transcriptRows';
import { IconButton, useColors } from './ui';

type Props = {
  rows: ReturnType<typeof transcriptRows>;
  close: () => void;
  jump: (index: number, query: string, hits: number[]) => void;
};

export function NavigationSheet({ rows, close, jump }: Props) {
  const c = useColors();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const items = useMemo(() => rows.flatMap((row, index) => row.role === 'work' ? [] :
    [{ index, role: row.role, text: plainText(row.text) }]), [rows]);
  const matches = useMemo(() => items.filter(item => term ? item.text.toLowerCase().includes(term) : item.role === 'user'), [items, term]);
  return <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.background, paddingHorizontal: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ flex: 1, color: c.text, fontSize: 20, fontWeight: '700' }}>Find in chat</Text>
        <IconButton name="close" label="Close search" onPress={close} />
      </View>
      <TextInput value={query} onChangeText={setQuery} placeholder="Search messages" accessibilityLabel="Search messages"
        autoCorrect={false} returnKeyType="search" placeholderTextColor={c.secondary}
        style={{ fontSize: 16, padding: 12, borderRadius: 12, backgroundColor: c.grouped, color: c.text }}
        onSubmitEditing={() => { if (matches.length) jump(matches[0].index, query.trim(), matches.map(m => m.index)); }} />
      <Text style={{ color: c.secondary, marginVertical: 12 }}>{term ? matches.length + ' matching messages' : 'Jump to a turn'} · Loaded history</Text>
      <FlatList keyboardShouldPersistTaps="handled" data={matches} keyExtractor={item => String(item.index)}
        renderItem={({ item }) => {
          const start = Math.max(0, item.text.toLowerCase().indexOf(term) - 55);
          return <Pressable accessibilityRole="button" onPress={() => jump(item.index, query.trim(), matches.map(m => m.index))}
            style={{ paddingVertical: 13, gap: 4, borderTopWidth: 1, borderColor: c.separator }}>
            <Text style={{ color: c.accent, fontWeight: '600' }}>{item.role === 'user' ? 'You' : 'Hermes'}</Text>
            <Text numberOfLines={3} style={{ color: c.text, lineHeight: 22, fontSize: 16 }}>{start ? '…' : ''}{item.text.slice(start, start + 250)}</Text>
          </Pressable>;
        }} />
    </SafeAreaView>
  </Modal>;
}
