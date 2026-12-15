import type { Message } from './gateway';

function messageText(message: Message) {
  if (typeof message.display_content === 'string') return message.display_content;
  if (typeof message.text === 'string' && message.text) return message.text;
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map(part => {
      if (typeof part?.text === 'string') return part.text;
      return part?.type === 'image_url' || part?.type === 'image' ? '[Image]' : '';
    }).filter(Boolean).join('\n');
  }
  return '';
}

type Entry = { text: string; context?: string | null };
type MessageRow = { kind?: string | null; key: number | string; role: 'user' | 'assistant'; text: string; timestamp: Message['timestamp'] };
export type WorkRow = { key: string; role: 'work'; entries: Entry[]; duration: number };

export function messageDate(timestamp: Message['timestamp']) {
  if (timestamp == null) return null;
  const date = new Date(typeof timestamp === 'number' ? timestamp * 1000 : timestamp);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function transcriptRows(messages: readonly Message[]) {
  const rows: (MessageRow | WorkRow)[] = [];
  let entries: Entry[] = [];
  let workStart: number | undefined;
  let lastActivity: number | undefined;
  let workKey = '';

  function flush() {
    if (entries.length) {
      const duration = workStart !== undefined && lastActivity !== undefined
        ? Math.max(0, Math.floor((lastActivity - workStart) / 1000)) : 0;
      rows.push({ role: 'work', key: workKey, duration, entries });
      entries = [];
      workKey = '';
      workStart = lastActivity;
    }
  }

  messages.forEach((message, index) => {
    if (message.display_metadata?.model_only || message.display_kind === 'hidden' || message.display_kind === 'internal') return;
    const key = message.row_id ?? `message-${index}`;
    const now = messageDate(message.timestamp)?.getTime();
    if (message.role === 'system' && message.row_kind === 'compaction') {
      flush();
      rows.push({ key, role: 'assistant', text: '**Context summary**\n\n' + messageText(message), timestamp: message.timestamp });
      return;
    }
    const report = message.role === 'user' && (message.display_kind === 'process_complete' ||
      message.display_kind === 'async_delegation_complete' || /^\s*\[ASYNC DELEGATION [^\n]+\]/.test(messageText(message)));
    if (message.role === 'tool' || report) {
      workKey ||= `work-${key}`;
      workStart ??= now;
      lastActivity = now ?? lastActivity;
      entries.push({ text: report ? 'Background report' : message.name || 'Tool',
        context: message.context || messageText(message).slice(0, 4000) || undefined });
      return;
    }
    if (message.role !== 'assistant' && message.role !== 'user') return;
    if (message.role === 'assistant' && Array.isArray(message.display_commentary) && message.display_commentary.length) {
      workKey ||= `work-${key}`;
      workStart ??= now;
      lastActivity = now ?? lastActivity;
      for (const text of message.display_commentary) {
        if (typeof text === 'string' && text) entries.push({ text });
      }
    }
    const text = messageText(message);
    if (!text) return;
    flush();
    rows.push({ key, kind: message.display_kind, role: message.role, text, timestamp: message.timestamp });
    workStart = now;
    lastActivity = now;
  });
  flush();
  return rows;
}
