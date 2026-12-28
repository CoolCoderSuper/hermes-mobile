import { clarificationPrompt, snapshotRequests } from './clarification.ts';
import { chatSource, contextUsage, destination, mergeAgents, savedAgents, type Agent } from './chatDetails.ts';
import type { Thread } from './activity';
import type { GatewayEvent, Message, ModelConfirmation, ServerRequest, Session, Snapshot } from './gateway';
import { speedFrom } from './modelOptions.ts';
import type { Speed } from './modelOptions';
import { cancelRequests, snapshotThread } from './sessionEvents.ts';

export type Chat = Thread & {
  title: string;
  source: string;
  usage?: ReturnType<typeof contextUsage>;
  agents: Agent[];
  model?: string | null;
  provider?: string | null;
  effort?: string | null;
  effortWire?: string | null;
  nextEffort?: string | null;
  speed?: Speed;
  modelConfirmation?: ModelConfirmation;
  revision: number;
  messages: Message[];
  stream: string;
  replyStartedAt?: number;
  activity: string;
  running: boolean;
  requests: ServerRequest[];
};

export function restoreChat(snapshot: Snapshot, previous: Chat | null, fallback?: Session) {
  const thread = snapshotThread(snapshot, fallback?.session_id);
  const old = previous?.id === thread.id ? previous : null;
  const title = snapshot.info?.title || fallback?.title || old?.title || 'New conversation';
  const messages = snapshot.display_messages ?? snapshot.messages ?? [];
  const sameRun = snapshot.running && old?.running && old.epoch === thread.epoch &&
    old.generation === thread.generation && old.sequence <= thread.sequence;
  const reported = chatSource(snapshot) || chatSource(snapshot.info);
  const previousSource = chatSource(fallback) || old?.source;
  const source = previousSource && destination(previousSource) && !destination(reported)
    ? previousSource : reported && reported !== 'local' ? reported : previousSource || reported;
  const chat: Chat = {
    source, agents: mergeAgents(savedAgents(snapshot), old?.agents ?? [], false),
    usage: contextUsage(snapshot.usage) ?? contextUsage(snapshot.info?.usage) ?? old?.usage,
    ...thread, title, model: snapshot.info?.model, provider: snapshot.info?.provider,
    effort: snapshot.info?.reasoning_effort,
    effortWire: snapshot.info?.reasoning_effort_wire,
    nextEffort: old?.nextEffort,
    speed: speedFrom(snapshot.info?.service_tier, snapshot.info?.fast) ?? old?.speed,
    modelConfirmation: old?.modelConfirmation,
    revision: snapshot.revision ?? 0,
    messages, running: snapshot.running,
    requests: snapshotRequests(snapshot), stream: sameRun ? old.stream : '', activity: '',
    replyStartedAt: sameRun ? old.replyStartedAt : undefined,
  };
  return { chat, lastSeen: sameRun && old.stream ? old.sequence : 0 };
}

// Only ordered events for this conversation reach this point. The caller handles I/O.
export function applyChatEvent(current: Chat, event: GatewayEvent, now = Date.now() / 1000) {
  let error: string | undefined;
  let progress = false;
  const next = { ...current, sequence: event.seq ?? current.sequence };
  const data = event.payload ?? {};
  if (typeof data.revision === 'number') next.revision = Math.max(next.revision, data.revision);
  next.usage = contextUsage(data.usage) ?? next.usage;
  if (event.type.startsWith('subagent.') && typeof data.subagent_id === 'string') {
    next.agents = mergeAgents(next.agents, [{ ...data, subagent_id: data.subagent_id,
      status: typeof data.status === 'string' ? data.status : event.type === 'subagent.complete' ? 'finished' : 'running' }], false);
  }
  switch (event.type) {
    case 'error':
      error = String(data.message || data.error || 'Hermes reported an error.');
      break;
    case 'message.start':
      next.running = true;
      next.generation = event.execution_generation ?? next.generation;
      if (!current.running || next.generation !== current.generation) {
        next.stream = '';
        next.activity = '';
        next.replyStartedAt = undefined;
      }
      next.replyStartedAt ??= now;
      break;
    case 'message.delta':
      progress = true;
      if (typeof data.text === 'string') {
        next.stream += data.text;
        next.activity = '';
      }
      break;
    case 'tool.start':
      progress = true;
      next.activity = typeof data.name === 'string' ? `Running ${data.name}` : 'Running a tool';
      break;
    case 'tool.complete':
      progress = true;
      next.activity = '';
      break;
    case 'session.info': {
      const source = chatSource({ source: data.source, created_source: data.created_source });
      if (source && (destination(source) || !next.source || !destination(next.source))) next.source = source;
      if (typeof data.model === 'string') next.model = data.model;
      if (typeof data.provider === 'string') next.provider = data.provider;
      if (typeof data.reasoning_effort === 'string' || data.reasoning_effort === null) next.effort = data.reasoning_effort;
      if (typeof data.reasoning_effort_wire === 'string' || data.reasoning_effort_wire === null) next.effortWire = data.reasoning_effort_wire;
      next.speed = speedFrom(data.service_tier, data.fast) ?? next.speed;
      if (typeof data.running === 'boolean') next.running = data.running;
      next.generation = event.execution_generation ??
        (typeof data.execution_generation === 'number' ? data.execution_generation : next.generation);
      break;
    }
    case 'session.updated':
      if (data.operation === 'reasoning' && data.status !== 'deferred') next.nextEffort = undefined;
      if (data.operation === 'model' && data.status === 'confirmation_required' &&
          typeof data.confirm === 'string' && typeof data.target_model === 'string' &&
          typeof data.target_provider === 'string') {
        next.modelConfirmation = {
          choice: { model: data.target_model, provider: data.target_provider },
          confirm: data.confirm,
          message: typeof data.confirm_message === 'string' ? data.confirm_message : 'Change the model for this conversation?',
        };
      } else if (data.operation === 'model' && data.status === 'refused') {
        next.modelConfirmation = undefined;
        error = typeof data.reason === 'string' ? data.reason : 'Hermes could not change the model.';
      }
      break;
    case 'session.title':
      if (typeof data.title === 'string' && data.title.trim()) {
        next.title = data.title;
      }
      break;
    case 'clarify.request': {
      const request = clarificationPrompt(data, event.execution_generation ?? current.generation);
      if (request && !current.requests.some(item => item.id === request.id)) {
        next.requests = [...current.requests, request];
      }
      break;
    }
    case 'clarify.settled':
      if (typeof data.prompt_id === 'string') {
        next.requests = current.requests.filter(item => item.prompt?.prompt_id !== data.prompt_id);
      }
      break;
    case 'request.cancel':
    case 'approval.cancelled':
      next.requests = cancelRequests(next.requests, data);
      break;
    case 'message.complete':
      if (typeof data.error === 'string' && data.error) error = data.error;
      next.activity = '';
      next.running = false;
      next.requests = [];
      break;
    default:
      // Unrendered gateway events can also arrive at token frequency.
      progress = next.agents === current.agents && next.usage === current.usage;
  }
  return { chat: next, error, progress };
}
