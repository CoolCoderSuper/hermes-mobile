import { clarificationPrompt, snapshotRequests } from './clarification.ts';
import type { Activity } from './activity';
import { mergeAgents, type Agent } from './chatDetails.ts';
import { applyChatEvent, restoreChat, type Chat } from './chatState.ts';
import { errorText, RpcError, type Gateway, type GatewayEvent, type Message, type ServerRequest, type Session, type Snapshot } from './gateway.ts';
import { eventAction, replayText, snapshotThread, type ReplayFrame } from './sessionEvents.ts';
import type { SessionList } from './sessionList';

type Preview = Pick<Chat, 'title' | 'messages'>;
type ThreadState = {
  chat: Chat | null;
  preview: Preview | null;
  attaching: boolean;
  threadError: string;
  error: string;
};

// One controller per gateway. A reconnect keeps the selection and previews,
// but cancels outstanding reads before the next socket starts delivering events.
export class ThreadController {
  onBackgroundComplete?: (id: string) => void;
  private client?: Gateway;
  private selected: Session | null = null;
  private reading: { frames: (GatewayEvent | ServerRequest)[] } | null = null;
  private previews = new Map<string, Preview>();
  private listeners = new Set<() => void>();
  private state: ThreadState = { chat: null, preview: null, attaching: false, threadError: '', error: '' };
  private published = this.state;
  private progressListeners = new Set<() => void>();
  private progressTimer?: ReturnType<typeof setTimeout>;
  private activity: Activity;
  private list: Pick<SessionList, 'changed'>;

  constructor(activity: Activity, list: Pick<SessionList, 'changed'>) {
    this.activity = activity;
    this.list = list;
  }

  snapshot = () => this.published;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  // Only the live transcript needs intermediate text. Keep the external store
  // snapshot stable even if React reads it during an unrelated render.
  subscribeProgress = (base: Chat, show: (chat: Chat) => void) => {
    const refresh = () => {
      if (this.published.chat === base && this.chat && this.chat !== base) show(this.chat);
    };
    this.progressListeners.add(refresh);
    refresh();
    return () => { this.progressListeners.delete(refresh); };
  };

  private update(patch: Partial<ThreadState>, progress = false) {
    this.state = { ...this.state, ...patch };
    if (progress) {
      // Always advance the sequence immediately, including for buffered replay.
      // Schedule once per window so a continuous stream can't starve the UI.
      this.progressTimer ??= setTimeout(() => {
        this.progressTimer = undefined;
        for (const listener of this.progressListeners) listener();
      }, 50);
      return;
    }
    clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.published = this.state;
    for (const listener of this.listeners) listener();
  }

  get chat() { return this.state.chat; }
  get selectedId() { return this.selected?.session_id; }
  get attaching() { return this.state.attaching; }

  publish(chat: Chat) { this.update({ chat }); }
  onRoster = (client: Gateway, session: string, rows: Agent[]) => {
    const chat = this.chat;
    if (this.client !== client || chat?.id !== session) return;
    this.publish({ ...chat, agents: mergeAgents(chat.agents, rows, true) });
  };
  setError(error: string) { this.update({ error }); }

  connect(client: Gateway) {
    this.client = client;
    this.retryThread();
    void this.resumeBackground(client);
  }

  disconnect() {
    this.client = undefined;
    this.reading = null;
    this.update({ attaching: false });
  }

  private complete(id: string, event: GatewayEvent) {
    this.activity.finish(id, event.payload?.error ? 'failed' : 'complete');
    this.list.changed();
  }

  private remember(id: string, value: Preview) {
    const cache = this.previews;
    cache.delete(id);
    cache.set(id, { title: value.title, messages: value.messages.slice(-60) });
    if (cache.size > 8) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
  }

  acceptSnapshot(snapshot: Snapshot, fallback?: Session) {
    const { chat: next, lastSeen } = restoreChat(snapshot, this.state.chat, fallback);
    if (next.running || next.requests.length) {
      this.activity.watch(next);
      for (const request of next.requests) this.activity.request(next.storedId, request);
    } else {
      this.activity.finish(next.storedId, 'complete');
    }
    this.remember(next.storedId, next);
    if (fallback && fallback.session_id !== next.storedId) this.remember(fallback.session_id, next);
    this.selected = { session_id: next.storedId, title: next.title, source: next.source };
    this.update({ chat: next, preview: null });
    return lastSeen;
  }

  private async resume(session: Session) {
    const client = this.client;
    if (!client || this.reading) return;
    const operation = { frames: [] as (GatewayEvent | ServerRequest)[] };
    this.reading = operation;
    this.update({ attaching: true, threadError: '' });
    if (!this.state.chat && !this.previews.has(session.session_id)) {
      void client.call<{ rows: Message[] }>('session.transcript', {
        session_id: session.session_id, order: 'latest', limit: 60,
      }).then(result => {
        if (this.reading !== operation || this.state.chat) return;
        if (result.rows?.length) {
          const value = { title: session.title, messages: result.rows };
          this.remember(session.session_id, value);
          this.update({ preview: value });
        }
      }).catch(() => {});
    }
    try {
      const snapshot = await client.call<Snapshot>('session.resume', { session_id: session.session_id, display_projection: true });
      if (this.reading !== operation) {
        // A second resume on this connection reuses the existing subscription.
        const selectedId = this.selected?.session_id;
        const reopened = selectedId && [session.session_id, snapshot.session_id, snapshot.stored_session_id].includes(selectedId);
        if (this.client === client && !reopened && !this.activity.find(snapshot.session_id)) {
          this.detach(client, snapshot.session_id, snapshot.subscription_id);
        }
        return;
      }
      const lastSeen = this.acceptSnapshot(snapshot, session);
      if (snapshot.running && snapshot.replay_epoch && snapshot.last_sequence > lastSeen) {
        const replay = await client.call<{ events: ReplayFrame[] }>('session.events.since', {
          session_id: snapshot.session_id, last_seen: lastSeen, replay_epoch: snapshot.replay_epoch,
        }).catch(() => null);
        if (this.reading !== operation) return;
        const current = this.state.chat;
        if (current && Array.isArray(replay?.events)) {
          const text = replayText(current, replay.events, lastSeen);
          if (text) this.publish({ ...current, stream: current.stream + text });
        }
      }
      this.reading = null;
      this.update({ attaching: false });
      for (const frame of operation.frames) {
        if ('method' in frame) this.onRequest(frame);
        else this.onEvent(frame);
      }
      // A child may have started before this phone attached. Don't overwrite newer events.
      const attached = this.chat;
      if (attached?.running && !this.reading) {
        void client.call<{ subagents: Agent[] }>('subagent.list', { session_id: attached.id })
          .then(result => {
            if (Array.isArray(result.subagents) && this.chat?.agents === attached.agents && this.chat.running) {
              this.onRoster(client, attached.id, result.subagents);
            }
          }).catch(() => {});
      }
    } catch (cause) {
      if (this.reading !== operation) return;
      this.reading = null;
      this.update({ attaching: false, threadError: errorText(cause) });
    }
  }

  private detach(client: Gateway, sessionId: string, subscriptionId: string) {
    if (!subscriptionId) return;
    void client.call('session.detach', { session_id: sessionId, subscription_id: subscriptionId }).catch(() => {});
  }

  onEvent(event: GatewayEvent) {
    if (event.type === 'sessions.changed') {
      this.list.changed();
      return;
    }
    const current = this.state.chat;
    const watched = this.activity.find(event.session_id);
    if (watched && watched.storedId !== current?.storedId && watched.storedId !== this.selected?.session_id) {
      if (eventAction(watched, event) !== 'apply') return;
      if (event.seq !== undefined) watched.sequence = event.seq;
      if (event.type === 'message.start' && event.execution_generation !== undefined) {
        watched.generation = event.execution_generation;
      }
      if (event.type === 'clarify.request') {
        const request = clarificationPrompt(event.payload ?? {}, event.execution_generation ?? watched.generation);
        if (request) this.activity.request(watched.storedId, request);
      }
      if (event.type === 'message.complete') {
        this.complete(watched.storedId, event);
        this.onBackgroundComplete?.(watched.storedId);
        if (this.client) this.detach(this.client, watched.id, watched.subscriptionId);
      }
      return;
    }
    if (this.reading) {
      if (event.session_id) this.reading.frames.push(event);
      return;
    }
    if (!current) return;
    const action = eventAction(current, event);
    if (action === 'ignore') return;
    if (action === 'resync') {
      this.retryThread();
      return;
    }
    const { chat: next, error, progress } = applyChatEvent(current, event);
    this.update({ chat: next, ...(error && { error }) }, progress);
    if (event.type === 'clarify.request' && next.requests.length > current.requests.length) {
      this.activity.watch(next);
      this.activity.request(next.storedId, next.requests[next.requests.length - 1]);
    }
    if (next.title !== current.title) {
      this.selected = { session_id: next.storedId, title: next.title, source: next.source };
      this.list.changed();
    }
    if (event.type === 'message.complete') {
      this.complete(current.storedId, event);
      this.onBackgroundComplete?.(current.storedId);
      this.retryThread();
    } else if (event.type === 'transcript.changed' && !next.running) {
      this.retryThread();
    } else if (next.running && (event.type === 'message.start' || event.type === 'session.info')) {
      this.activity.watch(next);
    }
  }

  respond = async (id: string, result: Record<string, unknown>) => {
    const client = this.client;
    const chat = this.chat;
    const request = chat?.requests.find(item => item.id === id);
    if (!client || !chat || !request) return;
    try {
      if (request.prompt) {
        const answer = result.outcome === 'cancelled' ? '' : (result.answers as Record<string, string>)?.q0;
        if (typeof answer !== 'string') return;
        await client.call('clarify.respond', { session_id: chat.id, ...request.prompt, answer });
      } else {
        client.respond(id, result);
      }
      // A settled event or the next question can arrive before the RPC reply.
      const latest = this.chat;
      if (this.client === client && latest?.requests.includes(request)) {
        this.publish({ ...latest, requests: latest.requests.filter(item => item !== request) });
      }
    } catch (cause) {
      if (this.client === client && this.chat?.requests.includes(request)) this.setError(errorText(cause));
    }
  };

  onRequest(request: ServerRequest) {
    if (typeof request.params.session_id === 'string') this.activity.request(request.params.session_id, request);
    if (this.reading) {
      this.reading.frames.push(request);
      return;
    }
    const current = this.state.chat;
    if (!current || (request.params.session_id !== current.id && request.params.session_id !== current.storedId)) return;
    if (current.requests.some(item => item.id === request.id)) return;
    this.activity.watch(current);
    this.activity.request(current.storedId, request);
    this.publish({ ...current, requests: [...current.requests, request] });
  }

  private async resumeBackground(client: Gateway) {
    for (const thread of this.activity.all()) {
      if (thread.storedId === this.selected?.session_id || this.client !== client) continue;
      try {
        const snapshot = await client.call<Snapshot>('session.resume', {
          session_id: thread.storedId, display_projection: true,
        });
        if (this.client !== client || thread.storedId === this.selected?.session_id) continue;
        const requests = snapshotRequests(snapshot);
        if (!this.activity.find(thread.storedId) || (!snapshot.running && !requests.length)) {
          if (this.activity.finish(thread.storedId, 'complete')) this.onBackgroundComplete?.(thread.storedId);
          this.detach(client, snapshot.session_id, snapshot.subscription_id);
        } else {
          this.activity.watch(snapshotThread(snapshot, thread.storedId));
          for (const request of requests) this.activity.request(thread.storedId, request);
        }
      } catch (cause) {
        if (this.client === client && cause instanceof RpcError) this.activity.finish(thread.storedId, 'silent');
      }
    }
  }

  choose(session: Session | null, keepWatching: boolean) {
    if (session && session.session_id === this.selected?.session_id && (this.reading || (this.state.chat && !this.state.threadError))) return;
    const old = this.state.chat;
    this.reading = null;
    this.selected = session;
    this.update({
      chat: null, preview: session ? this.previews.get(session.session_id) ?? null : null,
      attaching: false, threadError: '', error: '',
    });
    const client = this.client;
    if (old && keepWatching && this.activity.find(old.storedId)) {
      this.activity.watch(old);
    } else if (old) {
      this.activity.finish(old.storedId, 'silent');
      if (client) this.detach(client, old.id, old.subscriptionId);
    }
    if (session) void this.resume(session);
  }

  retryThread() {
    if (this.selected) void this.resume(this.selected);
  }
}
