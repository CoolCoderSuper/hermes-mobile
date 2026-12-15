import { randomUUID } from 'expo-crypto';
import { useEffect, useMemo, useState } from 'react';
import type { Connection, Gateway, Session } from './gateway';
import { errorText } from './gateway';
import { loadSidebar, lookup, sharedRows, writeFlag, type Flag, type Sidebar, type SidebarRow } from './sidebar';
import type { ThreadController } from './threadController';

export function useSidebar(connection: Connection | null, online: boolean, gateway: React.RefObject<Gateway | null>,
  thread: ThreadController, sessions: Session[], stored: Session[], query: string) {
  const [snapshot, setSnapshot] = useState<{ connection: Connection | null; index: Sidebar; warning: string }>({
    connection: null, index: new Map(), warning: '',
  });
  const sync = useMemo(() => {
    let index: Sidebar = new Map();
    let request: AbortController | undefined;
    let pending: Promise<Sidebar | undefined> | undefined;
    const writes = new Set<string>();
    let reading: string | undefined;
    function setReading(id?: string) { reading = id; }
    const warn = (warning: string) => setSnapshot({ connection, index, warning });
    function cancel() {
      request?.abort();
      request = undefined;
      pending = undefined;
    }
    function refresh(force = false) {
      if (!connection || !gateway.current) return;
      if (pending && !force) return pending;
      cancel();
      const token = new AbortController();
      request = token;
      const timeout = setTimeout(() => token.abort(), 20000);
      pending = loadSidebar(connection, token.signal).then(rows => {
        if (request !== token) return;
        index = rows;
        warn('');
        return rows;
      }).catch(() => {
        if (request === token) warn('Read status unavailable. Check the Webapp or update the PC companion.');
        return undefined;
      }).finally(() => {
        clearTimeout(timeout);
        if (request === token) pending = undefined;
      });
      return pending;
    }
    async function change(row: SidebarRow, flag: Flag, value: boolean, automatic = false) {
      const client = gateway.current;
      if (!client || writes.has(row.id)) return;
      writes.add(row.id);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const revision = await writeFlag(client, row, flag, value, randomUUID());
            if (gateway.current !== client) return;
            const chat = thread.chat;
            if (chat && index.get(chat.storedId)?.id === row.id && revision && revision > chat.revision) {
              thread.publish({ ...chat, revision });
            }
            await refresh(true);
            return;
          } catch (error) {
            if (gateway.current !== client) return;
            if (!errorText(error).includes('revision_conflict') || attempt) throw error;
            const fresh = (await refresh(true))?.get(row.id);
            // Never retry an automatic receipt against a newer reply or manual flag.
            if (!fresh || automatic || fresh[flag] === value) return;
            row = fresh;
          }
        }
      } catch (error) {
        if (gateway.current === client) warn(errorText(error));
      } finally { writes.delete(row.id); }
    }
    async function read(id: string, stillVisible: () => boolean) {
      const chat = thread.chat;
      const row = (await refresh())?.get(id);
      if (row?.unread && stillVisible() && chat && thread.chat?.messages === chat.messages &&
          row.runtime_revision <= chat.revision) await change(row, 'unread', false, true);
    }
    async function background(id: string) {
      if (reading === id) return;
      const row = (await refresh())?.get(id);
      if (row && row.last_read_at === null && !row.unread && reading !== id) {
        await change(row, 'unread', true, true);
      }
    }
    return { refresh, change, cancel, read, background, setReading };
  }, [connection, gateway, thread]);
  useEffect(() => {
    thread.onBackgroundComplete = sync.background;
    return () => { thread.onBackgroundComplete = undefined; sync.cancel(); };
  }, [sync, thread]);
  useEffect(() => {
    if (online) void sync.refresh();
    else sync.cancel();
  }, [sync, stored, online]);
  const index = useMemo(() => snapshot.connection === connection ? snapshot.index : new Map<string, SidebarRow>(), [snapshot, connection]);
  const rows = useMemo(() => sharedRows(sessions, index, query), [sessions, index, query]);
  return {
    rows, read: sync.read, setReading: sync.setReading, warning: snapshot.connection === connection ? snapshot.warning : '',
    flag(session: Session, flag: Flag) {
      const row = lookup(index, session);
      if (row) void sync.change(row, flag, !row[flag]);
    },
    canEdit: (session: Session) => online && !!lookup(index, session),
  };
}
