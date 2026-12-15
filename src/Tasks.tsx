import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Modal, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Agent, Process } from './chatDetails';
import { errorText, type Gateway, type Message } from './gateway';
import { Transcript } from './Transcript';
import { transcriptRows } from './transcriptRows';
import { ActionButton, Icon, IconButton, useColors } from './ui';

type Props = { client: Gateway; session: string; agents: Agent[]; close: () => void; copy: (s: string) => void;
  onRoster: (client: Gateway, session: string, rows: Agent[]) => void };
type Page = { subagent_id: string; rows: Message[]; next_cursor?: string; running?: boolean; available?: boolean; reset?: boolean };

function Child({ client, session, id, copy }: Pick<Props, 'client' | 'session' | 'copy'> & { id: string }) {
  const c = useColors();
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const rows = useMemo(() => transcriptRows(messages), [messages]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let cursor: string | undefined;
    async function read() {
      if (AppState.currentState !== 'active') { timer = setTimeout(read, 2000); return; }
      try {
        const page = await client.call<Page>('session.transcript', {
          session_id: session, subagent_id: id, order: 'oldest', limit: 150, cursor,
        });
        if (!active) return;
        if (page.subagent_id !== id || !Array.isArray(page.rows)) throw new Error('Unexpected child transcript.');
        const replace = page.reset || !cursor;
        if (replace || page.rows.length) setMessages(previous => replace ? page.rows : [...previous, ...page.rows]);
        setError(page.available === false && !page.running ? 'No saved messages for this agent.' : '');
        const more = page.rows.length && page.next_cursor && page.next_cursor !== cursor;
        cursor = page.next_cursor;
        if (more || page.running) timer = setTimeout(read, more ? 0 : 2000);
        else if (page.rows.length === 0 && replace) setError('No saved messages for this agent.');
      } catch (cause) { if (active) setError(errorText(cause)); }
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [id, client, session, retry]);
  return <>
    {!!error && <><Text style={{ color: c.warning }}>{error}</Text><ActionButton label="Retry" quiet onPress={() => setRetry(n => n + 1)} /></>}
    <FlatList data={rows} contentContainerStyle={{ gap: 16, paddingVertical: 16 }}
      keyExtractor={item => String(item.key)} ListEmptyComponent={!error ? <ActivityIndicator /> : undefined}
      renderItem={({ item }) => <Transcript messages={[item]} copy={copy} limit={1} />} />
  </>;
}

export function Tasks({ client, session, agents, onRoster, close, copy }: Props) {
  const c = useColors();
  const [selected, select] = useState<Agent>();
  const [jobs, setJobs] = useState<Process[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (AppState.currentState === 'active') {
        const params = { session_id: session };
        const [a, p] = await Promise.allSettled([
          client.call<{ subagents: Agent[] }>('subagent.list', params),
          client.call<{ processes: Process[] }>('process.list', params),
        ]);
        if (!active) return;
        const issues: string[] = [];
        if (a.status === 'fulfilled' && Array.isArray(a.value.subagents)) {
          onRoster(client, session, a.value.subagents);
        } else issues.push('Subagent list unavailable.');
        if (p.status === 'fulfilled' && Array.isArray(p.value.processes)) {
          setJobs(p.value.processes.filter(job => job.session_id && job.status === 'running'));
        } else { setJobs([]); issues.push('Background tasks unavailable.'); }
        setError(issues.join(' '));
        setLoading(false);
      }
      timer = setTimeout(refresh, 3500);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [client, session, onRoster]);

  function stop(job: Process) {
    Alert.alert('Stop background task?', job.command || job.session_id, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Stop task', style: 'destructive', onPress: async () => {
        try {
          const result = await client.call<{error?: string}>('process.kill', { session_id: session, process_id: job.session_id });
          if (result.error) throw new Error(result.error);
          setJobs(old => old.filter(p => p.session_id !== job.session_id));
        } catch (cause) { Alert.alert('Could not stop task', errorText(cause)); }
      } },
    ]);
  }
  const back = () => selected ? select(undefined) : close();
  const hasJobs = jobs.length > 0;
  const hasAgents = agents.length > 0;
  const title = hasAgents && !hasJobs ? 'Subagents' : 'Tasks';
  return <Modal presentationStyle="pageSheet" animationType="slide" onRequestClose={back}>
    <SafeAreaView style={{ flex: 1, paddingHorizontal: 18, backgroundColor: c.background }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {selected && <IconButton name="arrow-back" label="Back to tasks" onPress={back} />}
        <Text numberOfLines={1} style={{ flex: 1, color: c.text, fontWeight: '700', fontSize: 19 }}>
          {selected ? selected.goal || selected.subagent_id : title}
        </Text>
        <IconButton name="close" label="Close tasks" onPress={close} />
      </View>
      {selected ? <Child client={client} id={selected.subagent_id} session={session} copy={copy} /> :
        <FlatList data={agents} keyExtractor={a => a.subagent_id}
          ListHeaderComponent={<>
            {loading && !hasAgents && <ActivityIndicator />}
            {!!error && <Text style={{ color: c.warning }}>{error}</Text>}
            {hasJobs && hasAgents && <Text style={{ color: c.secondary, marginVertical: 12 }}>Running processes</Text>}
            {jobs.map(job => <View key={job.session_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text selectable style={{ flex: 1, color: c.text }}>{job.command || job.session_id}</Text>
              <ActionButton label="Stop" quiet onPress={() => stop(job)} />
            </View>)}
            {hasJobs && hasAgents && <Text style={{ color: c.secondary, marginVertical: 12 }}>Subagents</Text>}
          </>}
          ListEmptyComponent={!loading && !error && !hasJobs ? <Text style={{ color: c.secondary }}>No tasks in this chat.</Text> : undefined}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => select(item)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 14, borderTopWidth: 1, borderColor: c.separator }}>
            <View style={{ flex: 1, gap: 5 }}>
              <Text numberOfLines={3} style={{ color: c.text, fontSize: 16 }}>{item.goal || item.subagent_id}</Text>
              {!!item.status && !['finished', 'completed'].includes(item.status) &&
                <Text style={{ color: ['failed', 'error', 'timeout'].includes(item.status) ? c.warning : c.secondary }}>
                  {item.status === 'running' ? 'Running' : item.status.charAt(0).toUpperCase() + item.status.slice(1)}
                </Text>}
            </View><Icon name="chevron-forward" size={17} />
          </Pressable>} />}
    </SafeAreaView>
  </Modal>;
}
