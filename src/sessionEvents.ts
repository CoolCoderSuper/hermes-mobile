import type { Thread } from './activity';
import type { GatewayEvent, ServerRequest, Snapshot } from './gateway';

export function snapshotThread(snapshot: Snapshot, fallbackId?: string): Thread {
  if (!snapshot?.session_id) throw new Error('Hermes returned no conversation ID.');
  return {
    id: snapshot.session_id,
    storedId: snapshot.stored_session_id || fallbackId || snapshot.session_id,
    subscriptionId: snapshot.subscription_id,
    epoch: snapshot.replay_epoch,
    generation: snapshot.execution_generation,
    sequence: snapshot.last_sequence ?? 0,
  };
}

// Sequence numbers restart when the gateway replaces its replay log.
export function eventAction(thread: Thread, event: GatewayEvent) {
  if (event.session_id !== thread.id && event.session_id !== thread.storedId) return 'ignore';
  if (event.type === 'session.replay_gap' ||
      (thread.epoch && event.replay_epoch && thread.epoch !== event.replay_epoch)) return 'resync';
  if (event.seq !== undefined && event.seq <= thread.sequence) return 'ignore';
  if (event.execution_generation !== undefined && event.execution_generation < thread.generation) return 'ignore';
  return 'apply';
}

export type ReplayFrame = GatewayEvent | { params: GatewayEvent };

// Both raw events and JSON-RPC envelopes occur in session.events.since.
export function replayText(thread: Thread, frames: ReplayFrame[], lastSeen: number) {
  let text = '';
  for (const frame of frames) {
    const event = 'params' in frame ? frame.params : frame;
    if (event.type !== 'message.delta' || event.execution_generation !== thread.generation) continue;
    if (event.session_id && event.session_id !== thread.id && event.session_id !== thread.storedId) continue;
    if (event.replay_epoch && thread.epoch && event.replay_epoch !== thread.epoch) continue;
    if (event.seq === undefined || event.seq <= lastSeen || event.seq > thread.sequence) continue;
    if (typeof event.payload?.text === 'string') text += event.payload.text;
    lastSeen = event.seq;
  }
  return text;
}

export function cancelRequests(requests: ServerRequest[], data: Record<string, unknown>) {
  const batch = Array.isArray(data.request_ids) ? data.request_ids : [];
  const ids = new Set([data.id, data.request_id, ...batch].filter(id => typeof id === 'string'));
  return requests.filter(({ id, params }) =>
    !ids.has(id) && !(typeof params.request_id === 'string' && ids.has(params.request_id)));
}
