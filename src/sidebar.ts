import type { Connection, Gateway, Session } from './gateway';
import { conversationRows } from './sessionPicker.ts';

export type SidebarRow = {
  id: string; title?: string; source?: string; created_source?: string; message_count: number;
  _lineage_ids?: string[]; _lineage_root_id?: string; hidden?: boolean; archived?: boolean;
  started_at?: number; last_active?: number; last_read_at: number | null;
  unread: boolean; pinned: boolean; runtime_revision: number;
};

export function sidebarIndex(rows: SidebarRow[]) {
  const index = new Map<string, SidebarRow>();
  for (const row of rows) {
    if (!row.id || typeof row.unread !== 'boolean' || !Number.isSafeInteger(row.runtime_revision)) {
      throw new Error('Shared read status unavailable.');
    }
    for (const key of [row.id, row._lineage_root_id, ...(row._lineage_ids ?? [])]) {
      if (key && !index.has(key)) index.set(key, row);
    }
  }
  return index;
}

export type Sidebar = ReturnType<typeof sidebarIndex>;

export async function loadSidebar(connection: Connection, signal: AbortSignal) {
  const rows: SidebarRow[] = [];
  for (;;) {
    const path = connection.paired ? '/mobile/sidebar?' :
      '/api/sessions?order=recent&limit=100&exclude_sources=cron,kanban,tool,oneshot,api_server,subagent&';
    const response = await fetch(connection.url + path + 'offset=' + rows.length, {
      headers: { Authorization: 'Bearer ' + connection.token }, credentials: 'omit', redirect: 'error', signal,
    });
    if (!response.ok) throw new Error('Shared read status unavailable.');
    const page = await response.json();
    if (!Array.isArray(page.sessions) || !Number.isSafeInteger(page.total)) throw new Error('Invalid sidebar page.');
    rows.push(...page.sessions);
    if (rows.length >= page.total || page.sessions.length < 100) break;
  }
  return sidebarIndex(rows);
}

export function lookup(index: Sidebar, session: Session) {
  return index.get(session.session_id) ?? index.get(session.resolved_id || '') ?? index.get(session.id || '');
}

// Include older pins and unread rows even when the picker only loaded the first page.
export function sharedRows(list: Session[], index: Sidebar, query: string) {
  const seen = new Set<SidebarRow>();
  const result: Session[] = [];
  for (const session of list) {
    const row = lookup(index, session);
    if (!row) { result.push(session); continue; }
    if (seen.has(row)) continue;
    seen.add(row);
    result.push({ ...session, pinned: row.pinned, unread: row.unread, hidden: row.hidden,
      archived: row.archived, source: row.source || session.source, created_source: row.created_source || session.created_source });
  }
  for (const row of new Set(index.values())) {
    if (seen.has(row) || (!row.pinned && !row.unread)) continue;
    if (query && ![row.title, row.id].some(s => s?.toLowerCase().includes(query.toLowerCase()))) continue;
    result.push({ ...row, title: row.title || '', session_id: row.id, last_active_at: row.last_active });
  }
  return conversationRows([], result, '');
}

export type Flag = 'unread' | 'pinned';
export async function writeFlag(client: Pick<Gateway, 'call'>, row: SidebarRow, flag: Flag, value: boolean, requestId: string) {
  const result = await client.call<{revision?: number; status?: string; reason?: string}>('session.mutate', {
    session_id: row.id, request_id: requestId, expected_revision: row.runtime_revision,
    operation: 'sidebar', payload: { [flag]: value },
  });
  if (result.status === 'refused') throw new Error(result.reason || 'Change refused.');
  return result.revision;
}
