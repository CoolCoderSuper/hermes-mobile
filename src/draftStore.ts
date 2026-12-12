import type { Attachment } from './attachments';

type Draft = { text: string; attachments: Attachment[] };
const empty: Draft = { text: '', attachments: [] };

export type DraftFiles = {
  readIndex(): string | null;
  writeIndex(json: string): void;
  locate(id: string, ext: string): { uri: string; size: number } | null;
  copy(item: Attachment): Promise<string>;
  remove(item: Attachment): void;
  dispose(): void;
};

function restoreAttachment(raw: unknown, files: DraftFiles): Attachment | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, ext, name } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-f0-9-]+$/i.test(id)) return null;
  if (typeof ext !== 'string' || !/^(jpg|png|gif|webp|bin)$/.test(ext)) return null;
  const file = files.locate(id, ext);
  if (!file?.size) return null;
  if (ext !== 'bin') return { id, ext, uri: file.uri };
  return typeof name === 'string' && name ? { id, ext, name, ...file } : null;
}

export class DraftStore {
  private entries = new Map<string, Draft>();
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private removed = new Set<Attachment>();
  private dirty = false;
  private disposed = false;
  private files?: DraftFiles;
  warning = '';

  constructor(files?: DraftFiles) {
    if (!files) return;
    this.files = files;
    try {
      const index = files.readIndex();
      if (index === null) return;
      const items: unknown = JSON.parse(index);
      if (!Array.isArray(items)) throw new Error('Invalid draft index');
      for (const row of items) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1]?.text !== 'string') {
          this.warning = 'Could not read a saved draft.';
          continue;
        }
        const [key, draft] = row;
        const saved = draft.attachments ?? draft.images ?? [];
        const attachments = Array.isArray(saved)
          ? saved.map(item => restoreAttachment(item, files)).filter(item => item !== null)
          : [];
        if (!Array.isArray(saved) || attachments.length !== saved.length) {
          this.warning = 'An attachment in a saved draft is missing.';
        }
        if (draft.text || attachments.length) this.entries.set(key, { text: draft.text, attachments });
      }
    } catch {
      this.warning = 'Could not open saved drafts on this phone.';
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  hasDrafts() {
    return this.entries.size > 0 || !!this.warning;
  }

  read(key: string) {
    return this.entries.get(key) ?? empty;
  }

  setText(key: string, text: string) {
    this.update(key, { ...this.read(key), text }, false);
  }

  async append(key: string, items: Attachment[], current: () => boolean) {
    const staged: Attachment[] = [];
    try {
      for (const item of items) {
        if (this.disposed || !current()) return false;
        const uri = this.files ? await this.files.copy(item) : item.uri;
        staged.push({ ...item, uri });
      }
      if (this.disposed || !current()) return false;
      // The caption may have changed while copying a large attachment.
      const draft = this.read(key);
      this.update(key, { ...draft, attachments: [...draft.attachments, ...staged] }, true);
      return true;
    } finally {
      const kept = this.read(key).attachments;
      for (const item of staged) {
        if (!kept.includes(item)) this.removeFile(item);
      }
    }
  }

  remove(key: string, id: string) {
    const draft = this.read(key);
    this.update(key, { ...draft, attachments: draft.attachments.filter(item => item.id !== id) }, true);
  }

  sent(key: string, sent: Draft, createdId: string) {
    if (this.disposed) return;
    const current = this.read(key);
    // Keep edits made during the upload. Only the first send creates a new key.
    const next = {
      text: current.text === sent.text ? '' : current.text,
      attachments: current.attachments.filter(item => !sent.attachments.includes(item)),
    };
    this.update(key, next, true, key || createdId);
  }

  private update(key: string, next: Draft, immediate: boolean, destination = key) {
    if (this.disposed) return;
    const previous = this.read(key);
    if (previous.attachments !== next.attachments) {
      for (const item of previous.attachments) {
        if (!next.attachments.includes(item)) this.removed.add(item);
      }
    }
    if (destination !== key) this.entries.delete(key);
    if (next.text || next.attachments.length) this.entries.set(destination, next);
    else this.entries.delete(destination);
    this.dirty = true;
    clearTimeout(this.timer);
    if (immediate) this.flush();
    else this.timer = setTimeout(this.flush, 300);
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  private removeFile(item: Attachment) {
    try {
      this.files?.remove(item);
    } catch {
      this.warning = 'Could not remove a saved attachment.';
      this.notify();
    }
  }

  flush = () => {
    clearTimeout(this.timer);
    if (!this.dirty || this.disposed) return;
    const previousWarning = this.warning;
    if (this.files) {
      const items = Array.from(this.entries, ([key, draft]) => [key, {
        text: draft.text, attachments: draft.attachments.map(({ id, ext, name }) => ({ id, ext, name })),
      }]);
      try {
        this.files.writeIndex(JSON.stringify(items));
        this.warning = '';
      } catch {
        this.warning = 'Could not save drafts. Check free space on the phone.';
        this.notify();
        return;
      }
    }
    this.dirty = false;
    // Only delete files after the disk index no longer points at them.
    for (const item of this.removed) this.removeFile(item);
    this.removed.clear();
    if (this.warning !== previousWarning) this.notify();
  };

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.files?.dispose();
  }
}
