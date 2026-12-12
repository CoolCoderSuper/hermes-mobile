import { randomUUID } from 'expo-crypto';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAlerts } from './alerts';
import { stageAttachments, type Attachment } from './attachments';
import { createDrafts, readAttachment } from './drafts';
import { CLIENT, errorText, RpcError } from './gateway';
import type { Connection, Gateway, GatewayEvent, ModelCatalog, ModelChoice, ServerRequest, Session, Snapshot } from './gateway';
import { applyModelChange, changeModelSetting, type ModelChange } from './modelSettings';
import { speedFrom, type Speed } from './modelOptions';
import { SessionList } from './sessionList';
import { SessionWork, unconfirmedSend } from './sessionWork';
import { ThreadController } from './threadController';
import { useGateway } from './useGateway';
import { useReadState } from './useReadState';

type OutgoingMessage = {
  text: string;
  attachments: Attachment[];
  model?: ModelChoice;
  effort?: string | null;
  speed?: Speed;
};

export function useHermes(connection: Connection | null, attempt: number, scope: string) {
  const drafts = useMemo(() => createDrafts(scope), [scope]);
  const { activity, setVisibleThread, ...alerts } = useAlerts(scope);
  const [busy, setBusy] = useState(false);
  const [profileEffort, setProfileEffort] = useState<string>();
  const [profileSpeed, setProfileSpeed] = useState<Speed>();
  const list = useMemo(() => new SessionList(), [connection]);
  const thread = useMemo(() => new ThreadController(activity, list), [activity, list]);
  const work = useMemo(() => new SessionWork(), [connection]);
  const { stored, sessions, cursor, listBusy, listError } = useSyncExternalStore(list.subscribe, list.snapshot);
  const view = useSyncExternalStore(thread.subscribe, thread.snapshot);
  const { markers, setReading } = useReadState(scope, stored);

  useEffect(() => {
    setProfileEffort(undefined);
    setProfileSpeed(undefined);
  }, [connection]);

  const handlers = useMemo(() => ({
    event: (event: GatewayEvent) => thread.onEvent(event),
    request: (request: ServerRequest) => thread.onRequest(request),
    connected(client: Gateway) {
      list.connect(client);
      thread.connect(client);
    },
    disconnected(denied: boolean) {
      thread.disconnect();
      list.disconnect();
      if (denied) activity.clear();
      setBusy(false);
      const warning = work.disconnect(scope, thread.selectedId);
      if (warning) thread.setError(warning);
    },
  }), [thread, list, work, activity, scope]);
  const { gateway, status, connectionError } = useGateway(connection, attempt, handlers);

  function choose(session: Session | null) {
    if (!work.busy) thread.choose(session, alerts.enabled);
  }

  async function loadModels() {
    const client = gateway.current;
    if (!client) throw new Error('Connect to Hermes to load models.');
    const sessionId = thread.chat?.id;
    void client.call<{ value?: unknown }>('config.get', { key: 'reasoning' }).then(({ value }) => {
      if (gateway.current === client && typeof value === 'string') setProfileEffort(value.trim().toLowerCase() || undefined);
    }).catch(() => {});
    void client.call<{ value?: unknown }>('config.get', { key: 'fast' }).then(({ value }) => {
      if (gateway.current === client) setProfileSpeed(speedFrom(value));
    }).catch(() => {});
    return client.call<ModelCatalog>('model.options', { explicit_only: true, ...(sessionId && { session_id: sessionId }) });
  }

  async function changeSetting(change: ModelChange) {
    const client = gateway.current;
    const current = thread.chat;
    const request = client && current && !thread.attaching ? work.begin() : undefined;
    if (!client || !current || !request) {
      throw new Error('Wait for the conversation to be ready before changing its settings.');
    }
    setBusy(true);
    try {
      const result = await changeModelSetting(client, current, change, randomUUID());
      const latest = thread.chat;
      if (work.owns(request) && latest) thread.publish(applyModelChange(latest, current, change, result));
      return result;
    } catch (cause) {
      if (work.owns(request) && errorText(cause).includes('revision_conflict') && thread.selectedId) {
        thread.retryThread();
      }
      throw cause;
    } finally {
      if (work.finish(request)) setBusy(false);
    }
  }

  function switchModel(choice: ModelChoice, confirm?: string) {
    return changeSetting({ operation: 'model', payload: { ...choice, confirm } });
  }

  function setEffort(effort: string | null) {
    return changeSetting({ operation: 'reasoning', payload: { effort } });
  }

  function setSpeed(speed: Speed) {
    return changeSetting({ operation: 'fast', payload: { value: speed } });
  }

  function dismissModelConfirmation() {
    if (thread.chat?.modelConfirmation) thread.publish({ ...thread.chat, modelConfirmation: undefined });
  }

  async function send({ text, attachments, model, effort, speed }: OutgoingMessage) {
    const client = gateway.current;
    if (!client || thread.chat?.running || thread.attaching) return false;
    if (thread.selectedId && !thread.chat) return false;
    const operation = work.begin();
    if (!operation) return false;
    setBusy(true);
    thread.setError('');
    try {
      if (attachments.length) {
        // Explicit attachments keep a partial upload out of a later text-only send.
        await client.call('runtime.describe', {});
        if (!work.owns(operation)) return false;
      }
      if (!thread.chat) {
        const snapshot = await client.call<Snapshot>('session.create', {
          source: 'gui', request_id: randomUUID(), client: CLIENT,
          ...(model && { model: model.model, provider: model.provider }),
          ...(effort && { reasoning: effort }),
          ...(speed && { service_tier: speed === 'fast' ? 'priority' : speed }),
        });
        if (!work.owns(operation)) return false;
        thread.acceptSnapshot(snapshot);
      }
      const sessionId = thread.chat?.id;
      if (!sessionId) return false;
      const stillSending = () => work.owns(operation) && thread.chat?.id === sessionId;
      const prompt = await stageAttachments(client, sessionId, text, attachments, readAttachment, stillSending);
      const current = thread.chat;
      if (!prompt || !current || !stillSending()) return false;
      if (current.running) throw new Error('Wait for the current response to finish, then send again.');
      const shownText = [text, ...attachments.map(item => item.name || '[Image attachment]')].filter(Boolean).join('\n');
      thread.publish({ ...current, running: true, stream: '', activity: '', replyStartedAt: undefined,
        messages: [...current.messages, { role: 'user', text: shownText, timestamp: Date.now() / 1000 }] });
      activity.watch(current);
      operation.submission = { scope, storedId: current.storedId };
      await client.call('prompt.submit', {
        session_id: sessionId, submission_id: randomUUID(), ...prompt,
      });
      return work.owns(operation) ? current.storedId : false;
    } catch (cause) {
      if (work.owns(operation)) {
        const submitted = operation.submission;
        thread.setError(submitted && !(cause instanceof RpcError) ? unconfirmedSend : errorText(cause));
        if (submitted && cause instanceof RpcError) activity.finish(submitted.storedId, 'silent');
        if (submitted && thread.selectedId && gateway.current) thread.retryThread();
      }
      return false;
    } finally {
      if (work.finish(operation)) setBusy(false);
    }
  }

  async function stop() {
    const current = thread.chat;
    if (!current || !gateway.current) return;
    const operation = work.begin();
    if (!operation) return;
    setBusy(true);
    try {
      await gateway.current.call('session.interrupt', {
        session_id: current.id, execution_generation: current.generation, hold_queue: true,
      });
    } catch (cause) {
      if (work.owns(operation)) thread.setError(errorText(cause));
    } finally {
      if (work.finish(operation)) setBusy(false);
    }
  }

  function respond(id: string, result: Record<string, unknown>) {
    const current = thread.chat;
    if (!current || !gateway.current || !current.requests.some(request => request.id === id)) return;
    try {
      gateway.current.respond(id, result);
      thread.publish({ ...current, requests: current.requests.filter(request => request.id !== id) });
    } catch (cause) {
      thread.setError(errorText(cause));
    }
  }

  return {
    drafts, alerts, status, busy, choose,
    conversations: {
      drafts, status, busy, connectionError, sessions, cursor, listBusy, listError, markers, refresh: list.refresh,
    },
    conversation: {
      ...view, status, connectionError, setReading, setVisibleThread, respond,
      retryThread: () => thread.retryThread(), dismissError: () => thread.setError(''),
      composer: {
        chat: view.chat, attaching: view.attaching, status, drafts, busy, send, stop, loadModels,
        switchModel, setEffort, setSpeed, dismissModelConfirmation, profileEffort, profileSpeed,
      },
    },
  };
}

export type Conversations = ReturnType<typeof useHermes>['conversations'];
export type Conversation = ReturnType<typeof useHermes>['conversation'];
