export type Connection = { url: string; token: string; paired?: boolean };

export type Session = {
  id?: string;
  session_id: string;
  resolved_id?: string | null;
  title: string;
  preview?: string | null;
  last_reply?: string | null;
  started_at?: number | null;
  last_active_at?: number | null;
  running?: boolean;
  pinned?: boolean;
  unread?: boolean;
  source?: string | null;
  created_source?: string | null;
  message_count?: number;
  hidden?: boolean;
  archived?: boolean;
};

export type SessionPage = { sessions: Session[]; next_cursor?: string | null };
export type ModelChoice = { model: string; provider: string };
export type ModelCapabilities = {
  reasoning?: boolean | null;
  reasoning_efforts?: string[] | null;
  can_disable_reasoning?: boolean | null;
  fast?: boolean;
  ultrafast?: boolean;
  context_window?: number | null;
};
export type ModelProvider = {
  slug: string;
  name: string;
  models: string[];
  aliases?: string[] | null;
  capabilities?: Record<string, ModelCapabilities> | null;
};
export type ModelCatalog = ModelChoice & {
  providers: ModelProvider[];
};
export type ModelConfirmation = { choice: ModelChoice; confirm: string; message: string };
export type ModelMutation = {
  revision?: number;
  model?: string;
  provider?: string;
  effort?: string | null;
  confirm?: string;
  confirm_message?: string;
  status?: string;
  reason?: string;
  value?: string;
};
export type Message = {
  role: string;
  text?: string | null;
  content?: unknown;
  display_metadata?: { model_only?: boolean };
  row_kind?: string;
  display_kind?: string | null;
  display_content?: string | null;
  display_commentary?: string[] | null;
  tool_name?: string | null;
  tool_call_id?: string | null;
  name?: string | null;
  context?: string | null;
  row_id?: number;
  timestamp?: number | string | null;
};
export type ServerRequest = {
  id: string;
  method: string;
  params: Record<string, unknown>;
  prompt?: { prompt_id: string; execution_generation: number };
};
export type Snapshot = {
  source?: string;
  created_source?: string;
  usage?: unknown;
  session_id: string;
  stored_session_id?: string;
  subscription_id: string;
  messages: Message[];
  display_messages?: Message[] | null;
  info: {
    source?: string;
    created_source?: string;
    usage?: unknown;
    title?: string | null;
    model?: string | null;
    provider?: string | null;
    reasoning_effort?: string | null;
    reasoning_effort_wire?: string | null;
    service_tier?: string | null;
    fast?: boolean | null;
  };
  revision?: number;
  running: boolean;
  execution_generation: number;
  last_sequence: number;
  replay_epoch?: string;
  open_requests?: ServerRequest[] | null;
  prompts?: Record<string, unknown>[] | null;
};

export type GatewayEvent = {
  type: string;
  session_id?: string;
  seq?: number;
  replay_epoch?: string;
  execution_generation?: number;
  payload?: Record<string, unknown>;
};

export const CLIENT = { name: 'hermes-mobile', version: '1.0.1', kind: 'mobile' };
const PROTOCOL = 'hermes-gateway-v1';
const TIMEOUT = 15_000;

export function validateConnection(input: Connection): Connection {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error('Enter a full gateway address, including http:// or https://.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Enter the gateway origin, for example http://100.64.0.12:9120.');
  }
  const token = input.token.trim();
  if (!/^[!-~]+$/.test(token)) throw new Error('Enter the deployment session token from your computer.');
  return { url: url.origin, token, ...(input.paired && { paired: true }) };
}

export class AccessDenied extends Error {}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.';

export class RpcError extends Error {
  readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

type Listener = {
  event: (event: GatewayEvent) => void;
  request: (request: ServerRequest) => void;
  close: (error: Error) => void;
};

const networkHint = 'Check the gateway address and your network.';

export class Gateway {
  private readonly listener: Listener;
  private socket?: WebSocket;
  private readonly abort = new AbortController();
  private nextId = 0;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(listener: Listener) {
    this.listener = listener;
  }

  async connect(input: Connection) {
    const connection = validateConnection(input);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`The gateway did not respond. ${networkHint}`)), TIMEOUT);
    });
    try {
      await Promise.race([this.handshake(connection), deadline]);
      if (this.closed) throw new Error('Connection closed.');
      this.heartbeat = setInterval(() => {
        void this.call('gateway.ping', {}, 6000).catch(() => {
          this.end(new Error(`The gateway stopped responding. ${networkHint}`));
        });
      }, 25_000);
    } catch (error) {
      this.close();
      if (error instanceof TypeError || error instanceof SyntaxError || (error instanceof Error && /^fetch failed/i.test(error.message))) {
        throw new Error(`Could not reach the Hermes Webapp. ${networkHint}`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async handshake(connection: Connection) {
    const ticket = await this.requestTicket(connection);
    await this.openSocket(connection.url, ticket);
    const capabilities = { client: CLIENT, server_requests: true };
    try {
      await this.call('client.hello', { capabilities });
    } catch (error) {
      if (!(error instanceof RpcError) || error.code !== -32601) throw error;
      await this.call('client.capabilities', capabilities);
    }
  }

  private async requestTicket(connection: Connection) {
    const request = () => fetch(`${connection.url}/api/webapp/socket-ticket?socket=gateway`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${connection.token}`, Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: this.abort.signal,
    });
    let response = await request();
    if ([502, 503, 504].includes(response.status)) {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (this.closed) throw new Error('Connection closed.');
      response = await request();
    }
    if (response.status === 401 || response.status === 403) {
      throw new AccessDenied(connection.paired ? 'This phone no longer has access. Scan a new code in Gateway settings.'
        : 'Hermes rejected the session token. Check the token or pair again.');
    }
    if (!response.ok) throw new Error(`The Webapp ticket request returned HTTP ${response.status}. ${networkHint}`);
    const { ticket } = await response.json();
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(ticket)) {
      throw new Error('Hermes returned an invalid socket ticket.');
    }
    return ticket;
  }

  private openSocket(url: string, ticket: string) {
    return new Promise<void>((resolve, reject) => {
      if (this.closed) throw new Error('Connection closed.');
      const socket = new WebSocket(url.replace(/^http/, 'ws') + '/api/ws', [PROTOCOL, `hermes-gateway-ticket.${ticket}`]);
      this.socket = socket;
      const cancelled = () => reject(new Error('Connection closed.'));
      this.abort.signal.addEventListener('abort', cancelled, { once: true });
      socket.onmessage = ({ data }) => {
        if (this.closed || typeof data !== 'string') return;
        let frame;
        try {
          frame = JSON.parse(data);
        } catch {
          return;
        }
        if (frame?.method === 'event' && typeof frame.params?.type === 'string') {
          if (frame.params.type === 'gateway.ready') {
            this.abort.signal.removeEventListener('abort', cancelled);
            resolve();
          }
          this.listener.event(frame.params);
        } else if (typeof frame?.method === 'string' && typeof frame.id === 'string') {
          this.listener.request({ ...frame, params: frame.params ?? {} });
        } else if (typeof frame?.id === 'number') {
          const pending = this.pending.get(frame.id);
          if (frame.error) pending?.reject(new RpcError(frame.error.message, frame.error.code));
          else pending?.resolve(frame.result);
        }
      };
      const disconnected = () => {
        const error = new Error(`The Hermes gateway disconnected. ${networkHint}`);
        reject(error);
        this.end(error);
      };
      socket.onerror = disconnected;
      socket.onclose = disconnected;
    });
  }

  call<T>(method: string, params: Record<string, unknown>, timeoutMs = TIMEOUT): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const fail = (error: Error) => {
        cleanup();
        reject(error);
      };
      const timeout = setTimeout(() => fail(new Error('Hermes did not respond in time.')), timeoutMs);
      const cleanup = () => {
        clearTimeout(timeout);
        this.pending.delete(id);
      };
      this.pending.set(id, { resolve: value => { cleanup(); resolve(value as T); }, reject: fail });
      try {
        this.send({ id, method, params });
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Could not send the gateway request.'));
      }
    });
  }

  respond(id: string, result: Record<string, unknown>) {
    this.send({ id, result });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    clearInterval(this.heartbeat);
    for (const pending of this.pending.values()) pending.reject(new Error('Connection closed.'));
    this.socket?.close();
  }

  private end(error: Error) {
    if (this.closed) return;
    this.close();
    this.listener.close(error);
  }

  private send(frame: Record<string, unknown>) {
    if (this.closed || this.socket?.readyState !== WebSocket.OPEN) throw new Error('Connect to Hermes first.');
    this.socket.send(JSON.stringify({ jsonrpc: '2.0', ...frame }));
  }
}
