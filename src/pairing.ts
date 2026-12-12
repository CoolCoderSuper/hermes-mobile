import type { Connection } from './gateway';

const prefix = 'hermes-mobile:';
const secret = /^[A-Za-z0-9_-]{43}$/;
const invalid = 'Scan the QR code in Hermes Mobile on your PC.';
const expired = 'This code expired or was already used. Show a new code on your PC.';

export function isPairingCode(text: string) {
  return text.trimStart().startsWith(prefix);
}

// The companion keeps its HTTPS origin across code and token rotations.
// Direct connections have no companion identity, so require matching credentials.
export function sameGateway(current: Connection | null, next: Connection | null) {
  if (!current || !next || current.url !== next.url) return false;
  if (current.paired || next.paired) return Boolean(current.paired && next.paired);
  return current.token === next.token;
}

export function readPairingCode(input: string) {
  const text = input.trim();
  if (!text.startsWith(prefix) || text.length > 2048) throw new Error(invalid);
  let data;
  try {
    data = JSON.parse(text.slice(prefix.length));
  } catch {
    throw new Error(invalid);
  }
  if (data?.version !== 2 || typeof data.url !== 'string' || typeof data.code !== 'string' ||
      !secret.test(data.code) || !Number.isSafeInteger(data.expiresAt)) throw new Error(invalid);
  if (data.expiresAt <= Date.now()) throw new Error(expired);
  let url;
  try {
    url = new URL(data.url);
  } catch {
    throw new Error(invalid);
  }
  if (url.protocol !== 'https:' || url.origin !== data.url) throw new Error(invalid);
  return { url: url.origin, code: data.code as string };
}

export async function pairPhone(input: string, platform: string): Promise<Connection> {
  const { url, code } = readPairingCode(input);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url + '/pair', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + code, 'X-Hermes-Platform': platform },
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    if (response.status === 401) throw new Error(expired);
    if (!response.ok) throw new Error('Check the connection status in Hermes Mobile on your PC.');
    const token = (await response.json())?.token;
    if (typeof token !== 'string' || !secret.test(token)) throw new Error(invalid);
    return { url, token, paired: true };
  } catch (cause) {
    if (controller.signal.aborted || cause instanceof TypeError || cause instanceof SyntaxError) {
      throw new Error('Could not reach your PC. Check your connection and scan a new code.');
    }
    throw cause;
  } finally {
    clearTimeout(timeout);
  }
}
