import { File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { Session } from './gateway';
import { updateReadState } from './readState';
import type { ReadState } from './readState';

function load(file: File | null): ReadState {
  try {
    if (file?.exists) {
      const { since, markers } = JSON.parse(file.textSync());
      if (Number.isFinite(since) && Array.isArray(markers)) return { since, markers: new Map(markers) };
    }
  } catch { /* A damaged index can be rebuilt from the next session list. */ }
  return { since: Date.now() / 1000, markers: new Map() };
}

export function useReadState(scope: string, sessions: Session[]) {
  const [reading, setReading] = useState<string | null>(null);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const index = useMemo(() => {
    // Share the pairing's private directory so forgetting it also clears badges.
    const file = scope && Platform.OS !== 'web' ? new File(Paths.document, 'drafts-' + scope, 'read.json') : null;
    return { file, state: load(file) };
  }, [scope]);
  const [state, setState] = useState(index.state);
  useEffect(() => {
    const sub = AppState.addEventListener('change', value => setActive(value === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const next = updateReadState(index.state, sessions, active ? reading : null);
    if (next !== index.state && index.file) {
      try {
        const folder = index.file.parentDirectory;
        folder.create({ intermediates: true, idempotent: true });
        const temp = new File(folder, 'read-next.json');
        temp.writeSync(JSON.stringify({ since: next.since, markers: Array.from(next.markers) }));
        temp.moveSync(index.file, { overwrite: true });
      } catch { /* Keep in-memory badges when the device is out of space. */ }
    }
    index.state = next;
    setState(next);
  }, [index, sessions, reading, active]);
  return { markers: state.markers, setReading };
}
