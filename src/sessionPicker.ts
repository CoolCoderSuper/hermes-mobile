import type { Session, SessionPage } from './gateway';

// Rune's local history picker excludes these background sessions.
const backgroundSources = new Set(['cron', 'kanban', 'tool', 'oneshot', 'api_server', 'subagent']);

export const sessionKey = (session: Session) => session.resolved_id || session.id || session.session_id;

export function readSessionPage(page: SessionPage): SessionPage {
  if (!Array.isArray(page?.sessions)) throw new Error('Hermes returned an invalid conversation list.');
  const sessions: Session[] = [];
  for (const row of page.sessions) {
    // Some versions of the live picker supply only id and omit the title.
    const id = row?.session_id || row?.id;
    if (typeof id !== 'string' || !id) continue;
    sessions.push({ ...row, session_id: id, title: typeof row.title === 'string' ? row.title : '' });
  }
  return { sessions, next_cursor: page.next_cursor ?? null };
}

export function mergeSessionPage(previous: SessionPage, page: SessionPage, mode: 'append' | 'poll' | 'replace') {
  if (mode === 'append') {
    const ids = new Set(previous.sessions.map(sessionKey));
    return { ...page, sessions: [...previous.sessions, ...page.sessions.filter(row => !ids.has(sessionKey(row)))] };
  }
  if (mode === 'poll' && page.next_cursor && previous.sessions.length > page.sessions.length) {
    // A new first row pushes the old last row onto the next page. Keep that row
    // and the cursor belonging to the oldest page we actually loaded.
    const boundary = page.sessions.at(-1);
    if (!boundary) return page;
    const index = previous.sessions.findIndex(row => sessionKey(row) === sessionKey(boundary));
    if (index < 0) return page;
    const fresh = new Set(page.sessions.map(sessionKey));
    const tail = previous.sessions.slice(index + 1).filter(row => !fresh.has(sessionKey(row)));
    return { ...previous, sessions: [...page.sessions, ...tail] };
  }
  return page;
}

function aliases(session: Session) {
  return [session.session_id, session.id, session.resolved_id].filter((id): id is string => Boolean(id));
}

function excluded(session: Session) {
  return session.hidden || session.archived || backgroundSources.has(session.source ?? '');
}

export function conversationRows(stored: Session[], live: Session[], query: string) {
  const rows = new Map<string, Session>();
  const known = new Map<string, string>();
  const excludedIds = new Set<string>();
  const search = query.toLowerCase();
  for (const session of stored) {
    if (excluded(session)) {
      for (const id of aliases(session)) excludedIds.add(id);
      continue;
    }
    if (!session.pinned && session.message_count === 0) continue;
    const key = sessionKey(session);
    rows.set(key, session);
    for (const id of aliases(session)) known.set(id, key);
  }
  for (const session of live) {
    const ids = aliases(session);
    if (excluded(session) || ids.some(id => excludedIds.has(id))) continue;
    if (!session.pinned && !session.running && session.message_count === 0) continue;
    const matched = ids.map(id => known.get(id)).find(Boolean);
    const existing = matched ? rows.get(matched) : undefined;
    if (existing && matched) {
      rows.set(matched, { ...existing, running: session.running });
    } else if (!search || [session.title ?? '', ...ids].some(value => value.toLowerCase().includes(search))) {
      const key = sessionKey(session);
      rows.set(key, session);
      for (const id of ids) known.set(id, key);
    }
  }
  return Array.from(rows.values()).sort((a, b) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
    (b.last_active_at ?? b.started_at ?? 0) - (a.last_active_at ?? a.started_at ?? 0) ||
    (b.started_at ?? 0) - (a.started_at ?? 0) || sessionKey(b).localeCompare(sessionKey(a)));
}
