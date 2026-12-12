import * as Network from 'expo-network';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { retryDelay } from './activity';
import { AccessDenied, Gateway, errorText } from './gateway';
import type { Connection, GatewayEvent, ServerRequest } from './gateway';

type Handlers = {
  connected: (client: Gateway) => void;
  disconnected: (denied: boolean) => void;
  event: (event: GatewayEvent) => void;
  request: (request: ServerRequest) => void;
};

// Only publish a client after the handshake. Opening, retrying and offline all
// expose null, so callers never need a separate readiness flag.
export function useGateway(connection: Connection | null, attempt: number, handlers: Handlers) {
  const gateway = useRef<Gateway | null>(null);
  const [status, setStatus] = useState<'offline' | 'connecting' | 'online'>('offline');
  const [connectionError, setConnectionError] = useState('');

  useEffect(() => {
    const { connected, disconnected, event, request } = handlers;
    setConnectionError('');
    if (!connection) {
      setStatus('offline');
      return;
    }

    let socket: Gateway | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let probing = false;
    let lastNetwork: Network.NetworkStateType | undefined;

    function close(denied: boolean) {
      const previous = socket;
      socket = null;
      gateway.current = null;
      previous?.close();
      if (previous) disconnected(denied);
    }

    const open = () => {
      retry = undefined;
      if (failures < 3) setStatus('connecting');
      const client = new Gateway({ event, request, close: failed });
      socket = client;
      function failed(cause: unknown) {
        if (socket !== client) return;
        const denied = cause instanceof AccessDenied;
        close(denied);
        if (denied || failures >= 2) {
          setStatus('offline');
          setConnectionError(errorText(cause));
        } else {
          setStatus('connecting');
        }
        if (!denied) retry = setTimeout(open, retryDelay(failures++));
      }
      void client.connect(connection).then(() => {
        if (socket !== client) return;
        failures = 0;
        gateway.current = client;
        setConnectionError('');
        setStatus('online');
        connected(client);
      }, failed);
    };

    function checkConnection() {
      if (retry) {
        clearTimeout(retry);
        open();
        return;
      }
      const client = gateway.current;
      if (!client || probing) return;
      probing = true;
      void client.call('gateway.ping', {}, 3000).catch(() => {
        if (socket !== client) return;
        close(false);
        open();
      }).finally(() => { probing = false; });
    }

    open();
    const network = Network.addNetworkStateListener(state => {
      if (lastNetwork === state.type) return;
      lastNetwork = state.type;
      if (state.isConnected) checkConnection();
    });
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') checkConnection();
    });
    return () => {
      network.remove();
      app.remove();
      clearTimeout(retry);
      close(false);
    };
  }, [connection, attempt, handlers]);

  return { gateway, status, connectionError };
}
