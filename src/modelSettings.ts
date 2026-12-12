import type { Chat } from './chatState';
import type { Gateway, ModelChoice, ModelMutation } from './gateway';
import { speedFrom, type Speed } from './modelOptions.ts';

export type ModelChange =
  | { operation: 'model'; payload: ModelChoice & { confirm?: string } }
  | { operation: 'reasoning'; payload: { effort: string | null } }
  | { operation: 'fast'; payload: { value: Speed } };

export async function changeModelSetting(client: Gateway, chat: Chat, change: ModelChange, requestId: string) {
  const { operation, payload } = change;
  const result = operation === 'fast'
    ? await client.call<ModelMutation>('config.set', { session_id: chat.id, key: 'fast', value: payload.value })
    : await client.call<ModelMutation>('session.mutate', {
        session_id: chat.id, request_id: requestId, operation, payload,
        expected_revision: chat.revision, expected_generation: chat.generation,
      });
  if (result.status === 'refused') throw new Error(result.reason || 'Hermes could not apply this change.');
  return result;
}

// A newer session.info event can arrive before the mutation's response.
export function applyModelChange(latest: Chat, original: Chat, change: ModelChange, result: ModelMutation): Chat {
  const revision = result.revision ?? latest.revision;
  if (latest.id !== original.id || result.confirm || revision < latest.revision) return latest;

  const next = { ...latest, revision };
  if (change.operation === 'fast') {
    next.speed = speedFrom(result.value ?? change.payload.value);
    return next;
  }
  if (result.status === 'deferred') {
    if (change.operation === 'reasoning') next.nextEffort = change.payload.effort;
    return next;
  }
  if (change.operation === 'model') {
    next.model = result.model ?? change.payload.model;
    next.provider = result.provider ?? change.payload.provider;
    next.modelConfirmation = undefined;
  }
  const requested = change.operation === 'reasoning' ? change.payload.effort : undefined;
  const effort = result.effort === undefined ? requested : result.effort;
  if (effort !== undefined) {
    next.effort = effort;
    next.nextEffort = undefined;
    if (latest.effort === original.effort) next.effortWire = undefined;
  }
  return next;
}
