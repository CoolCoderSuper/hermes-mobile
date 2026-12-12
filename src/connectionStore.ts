import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { validateConnection } from './gateway';
import type { Connection } from './gateway';
import { sameGateway } from './pairing';

const key = 'hermes.gateway.v1';

export type Pairing = {
  connection: Connection;
  scope: string;
};

// The scope keeps drafts, read markers and notifications private to one pairing.
export async function savePairing(connection: Connection | null, previous?: Pairing | null): Promise<Pairing | null> {
  if (!connection) {
    if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(key);
    return null;
  }
  const scope = previous && sameGateway(previous.connection, connection) ? previous.scope : randomUUID();
  if (Platform.OS !== 'web') {
    await SecureStore.setItemAsync(key, JSON.stringify({ ...connection, localId: scope }));
  }
  return { connection, scope };
}

export async function loadPairing(): Promise<Pairing | null> {
  if (Platform.OS === 'web') return null;
  const record = await SecureStore.getItemAsync(key);
  if (!record) return null;
  const saved = JSON.parse(record);
  if (saved && Object.hasOwn(saved, 'access')) {
    // The retired connector used credentials the companion cannot exchange.
    await SecureStore.deleteItemAsync(key);
    throw new Error('Pair again with a new setup code to connect this phone.');
  }
  const connection = validateConnection(saved);
  const scope = saved.localId;
  if (typeof scope !== 'string' || !/^[a-f0-9-]{36}$/i.test(scope)) return savePairing(connection);
  return { connection, scope };
}
