import type { Gateway, Session, SessionPage } from './gateway';
import { conversationRows, mergeSessionPage, readSessionPage } from './sessionPicker.ts';

type Refresh = { after?: string; search?: string; quiet?: boolean };
type ListState = {
  query: string;
  stored: Session[];
  sessions: Session[];
  cursor: string | null;
  listBusy: boolean;
  listError: string;
};

// A list belongs to one gateway. A reconnect keeps the last page and search,
// but no response from the old socket may replace the new socket's results.
export class SessionList {
  private client?: Pick<Gateway, 'call'>;
  private query = '';
  private live: Session[] = [];
  private pending?: { dirty: boolean };
  private liveRequest?: object;
  private listeners = new Set<() => void>();
  private state: ListState = { query: '', stored: [], sessions: [], cursor: null, listBusy: false, listError: '' };

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<ListState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  connect(client: Pick<Gateway, 'call'>) {
    this.client = client;
    void this.refresh();
  }

  disconnect() {
    this.client = undefined;
    this.pending = undefined;
    this.liveRequest = undefined;
    this.update({ listBusy: false, listError: '' });
  }

  changed() {
    if (this.pending) this.pending.dirty = true;
    else void this.refresh({ quiet: true });
  }

  private async refreshLive(client: Pick<Gateway, 'call'>) {
    const request = {};
    this.liveRequest = request;
    try {
      const page = await client.call<SessionPage>('session.list', { scope: 'live', picker: true, limit: 200 });
      if (this.liveRequest !== request) return;
      this.live = readSessionPage(page).sessions;
      this.update({ sessions: conversationRows(this.state.stored, this.live, this.query) });
    } catch {
      // Older gateways can still list stored conversations without a live overlay.
    }
  }

  refresh = async ({ after, search = this.query, quiet = false }: Refresh = {}) => {
    const query = search.trim().slice(0, 200);
    if (after && query !== this.query) return;
    if (query !== this.query) {
      this.query = query;
      this.update({ query, stored: [], sessions: [], cursor: null });
    }
    if (!this.client || ((after || quiet) && this.pending)) return;
    const request = { dirty: false };
    this.pending = request;
    this.update({ listBusy: !quiet, listError: '' });
    if (!after) void this.refreshLive(this.client);
    try {
      const page = await this.client.call<SessionPage>('session.list', {
        scope: 'stored', picker: true, limit: 40, ...(after && { cursor: after }), ...(query && { query }),
      });
      if (this.pending !== request) return;
      const previous = { sessions: this.state.stored, next_cursor: this.state.cursor };
      const merged = mergeSessionPage(previous, readSessionPage(page), after ? 'append' : quiet ? 'poll' : 'replace');
      this.update({
        stored: merged.sessions, cursor: merged.next_cursor ?? null,
        sessions: conversationRows(merged.sessions, this.live, query),
      });
    } catch (cause) {
      if (this.pending === request) {
        this.update({ listError: cause instanceof Error ? cause.message : 'Could not load conversations.' });
      }
    } finally {
      if (this.pending === request) {
        this.pending = undefined;
        this.update({ listBusy: false });
        if (request.dirty) void this.refresh({ quiet: true });
      }
    }
  };
}
