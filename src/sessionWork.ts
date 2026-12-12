type Submission = { scope: string; storedId: string };
type Operation = { submission?: Submission };

export const unconfirmedSend = 'The send could not be confirmed. Check this conversation before sending again.';

// A socket owns one mutation at a time. Its old promises can settle after a
// reconnect, so only the operation that started the work can finish it.
export class SessionWork {
  private active?: Operation;

  get busy() { return !!this.active; }

  begin(): Operation | undefined {
    if (this.active) return;
    this.active = {};
    return this.active;
  }

  owns(operation: Operation) { return this.active === operation; }

  finish(operation: Operation) {
    if (!this.owns(operation)) return false;
    this.active = undefined;
    return true;
  }

  disconnect(scope: string, storedId?: string) {
    const submission = this.active?.submission;
    this.active = undefined;
    if (submission && submission.scope === scope && submission.storedId === storedId) return unconfirmedSend;
  }
}
