import type { Chat } from './chatState';
import type { Snapshot } from './gateway';

const local = new Set(['desktop','gui','app','local','cli','tui','acp','codex','gateway','kanban','oneshot']);
const names: Record<string,string> = { discord:'Discord', sms:'SMS', whatsapp:'WhatsApp', bluebubbles:'iMessage',
  photon:'iMessage', qqbot:'QQ', weixin:'WeChat', wecom:'WeCom', dingtalk:'DingTalk', homeassistant:'Home Assistant' };

export function chatSource(row?: { source?: unknown; created_source?: unknown }) {
  const source = typeof row?.source === 'string' ? row.source.trim().toLowerCase() : '';
  return source === 'local' && typeof row?.created_source === 'string' ? row.created_source.trim().toLowerCase() || source : source;
}

export function destination(source: string) {
  if (local.has(source)) return '';
  return Object.hasOwn(names, source) ? names[source] : source.replace(/[_-]+/g, ' ').replace(/^./, s => s.toUpperCase()) || 'Unknown destination';
}

export function contextUsage(value: unknown) {
  const v = value as Record<string, unknown> | undefined;
  const limit = v?.context_max;
  const count = v?.context_used;
  if (typeof limit !== 'number' || !(limit > 0) || typeof count !== 'number' || !(count >= 0)) return;
  return { limit, used: Math.min(count, limit), estimated: v?.context_estimated === true };
}

// Bind confirmation to the exact destination and run displayed when Send was tapped.
export function target(chat: Chat | null) {
  return chat ? JSON.stringify([chat.id, chat.storedId, chat.source, chat.title, chat.generation, chat.running]) : '';
}

export type Agent = { subagent_id: string; status?: string; goal?: string; last_tool?: string; tool_name?: string };
export type Process = { session_id: string; command?: string; status: string };

// The display projection labels tool calls but omits delegation results. Join it
// to the original rows in the same resume response, before dropping raw history.
export function savedAgents(snapshot: Snapshot): Agent[] {
  const calls = new Set<string>();
  for (const row of snapshot.display_messages ?? []) {
    if (row.role === 'tool' && row.name === 'delegate_task' && row.tool_call_id) calls.add(row.tool_call_id);
  }
  const saved = new Map<string, Agent>();
  function add(id: unknown, goal: unknown, status: unknown) {
    if (typeof id !== 'string' || !id.trim()) return;
    const previous = saved.get(id);
    const state = status === 'failed' || status === 'error' || status === 'timeout' ? 'failed'
      : status === 'interrupted' || status === 'cancelled' ? 'stopped' : 'finished';
    saved.set(id, { subagent_id: id, status: state,
      goal: typeof goal === 'string' && goal.trim() ? goal.trim() : previous?.goal });
  }
  for (const row of snapshot.messages ?? []) {
    if (row.role !== 'tool') continue;
    const name = row.tool_name || row.name;
    if (name ? name !== 'delegate_task' : !row.tool_call_id || !calls.has(row.tool_call_id)) continue;
    let result = row.content;
    if (typeof result === 'string') {
      try { result = JSON.parse(result); } catch { continue; }
    }
    if (!result || typeof result !== 'object') continue;
    const data = result as Record<string, unknown>;
    if (Array.isArray(data.subagent_ids)) {
      const goals = Array.isArray(data.goals) && data.goals.length === data.subagent_ids.length ? data.goals : [];
      data.subagent_ids.forEach((id, i) => add(id, goals[i], data.status));
    }
    // Synchronous delegations return one result or a batch of individual results.
    for (const item of Array.isArray(data.results) ? data.results : [data]) {
      if (item && typeof item === 'object' && !item.action) add(item.subagent_id, item.goal, item.status);
    }
  }
  return Array.from(saved.values()).reverse();
}

export function mergeAgents(agents: Agent[], rows: Agent[], roster: boolean) {
  const next = new Map(agents.map(a => [a.subagent_id, roster && a.status === 'running' ? { ...a, status: 'finished' } : a]));
  for (const row of rows) {
    if (!row?.subagent_id) continue;
    const previous = next.get(row.subagent_id);
    next.set(row.subagent_id, { ...previous, ...row, goal: row.goal || previous?.goal, status: row.status || 'running' });
  }
  return Array.from(next.values());
}
