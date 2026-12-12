import type { ServerRequest } from './gateway';

export type Thread = {
  id: string;
  storedId: string;
  subscriptionId: string;
  epoch?: string;
  generation: number;
  sequence: number;
};
export type AlertKind = 'complete' | 'approval' | 'clarify' | 'failed';

// A live session can acquire a new ID after the phone reconnects.
export class Activity {
  private runs = new Map<string, Thread>();
  private requests = new Map<string, Set<string>>();

  private alert: (sessionId: string, kind: AlertKind) => void;
  private listening: (active: boolean) => void;

  constructor(alert: Activity['alert'], listening: Activity['listening']) {
    this.alert = alert;
    this.listening = listening;
  }

  all() { return Array.from(this.runs.values()); }

  find(id?: string) {
    if (!id) return;
    const stored = this.runs.get(id);
    if (stored) return stored;
    for (const thread of this.runs.values()) if (thread.id === id) return thread;
  }

  watch({ id, storedId, subscriptionId, epoch, generation, sequence }: Thread) {
    if (!this.runs.size) this.listening(true);
    this.runs.set(storedId, { id, storedId, subscriptionId, epoch, generation, sequence });
  }

  request(sessionId: string, request: ServerRequest) {
    const thread = this.find(sessionId);
    if (!thread || (request.method !== 'approval' && request.method !== 'clarify')) return;
    const seen = this.requests.get(thread.storedId) ?? new Set();
    if (seen.has(request.id)) return;
    seen.add(request.id);
    this.requests.set(thread.storedId, seen);
    this.alert(thread.storedId, request.method);
  }

  finish(id: string, kind: 'complete' | 'failed' | 'silent') {
    const thread = this.find(id);
    if (!thread) return;
    this.runs.delete(thread.storedId);
    this.requests.delete(thread.storedId);
    if (kind !== 'silent') this.alert(thread.storedId, kind);
    if (!this.runs.size) this.listening(false);
    return thread;
  }

  clear() {
    this.runs.clear();
    this.requests.clear();
    this.listening(false);
  }
}

export function retryDelay(failures: number, jitter = Math.random()) {
  return Math.round(Math.min(25_000, 800 * 2 ** failures) * (1 + jitter * 0.2));
}
