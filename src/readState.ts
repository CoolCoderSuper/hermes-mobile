import type { Session } from './gateway';

type Marker = { reply: number | null; count: number | null; time: number; unread: boolean };
export type ReadState = { since: number; markers: Map<string, Marker> };

// Keep a fingerprint rather than a copy of each conversation preview.
function fingerprint(text: string) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash, 31) + text.charCodeAt(i) | 0;
  return hash;
}

export function updateReadState(state: ReadState, rows: Session[], reading: string | null) {
  let markers = state.markers;
  function save(id: string, marker: Marker) {
    if (markers === state.markers) markers = new Map(markers);
    markers.set(id, marker);
  }

  for (const row of rows) {
    const id = row.session_id;
    const previous = markers.get(id);
    const open = !!reading && (reading === id || reading === row.resolved_id || reading === row.id);
    const time = row.last_active_at ?? previous?.time ?? row.started_at ?? 0;
    if (previous && time < previous.time) {
      if (open && previous.unread) save(id, { ...previous, unread: false });
      continue;
    }
    const reply = row.last_reply ? fingerprint(row.last_reply) : previous?.reply ?? null;
    const total = row.message_count ?? null;
    const anotherTurn = previous?.count != null && total !== null && total > previous.count + 1;
    const received = !!row.last_reply && (previous?.reply == null
      ? time > state.since
      : reply !== previous.reply || anotherTurn);
    // A poll can land between the user's message and a repeated reply.
    // Keep counting from the last reply so two single-message updates still qualify.
    const count = previous?.count != null && !received ? Math.min(total ?? previous.count, previous.count) : total;
    const unread = !open && (received || !!previous?.unread);
    if (previous && previous.reply === reply && previous.time === time &&
        previous.count === count && previous.unread === unread) continue;
    save(id, { reply, time, count, unread });
  }
  if (reading) {
    const current = markers.get(reading);
    if (current?.unread) save(reading, { ...current, unread: false });
  }
  return markers === state.markers ? state : { since: state.since, markers };
}
