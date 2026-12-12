import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import type { Attachment } from './attachments';
import { DraftStore } from './draftStore';
import type { DraftFiles } from './draftStore';

export async function readAttachment({ uri }: Attachment) {
  return uri.startsWith('data:') ? uri.slice(uri.indexOf(',') + 1) : new File(uri).base64();
}

function phoneFiles(scope: string): DraftFiles {
  const folder = new Directory(Paths.document, 'drafts-' + scope);
  const index = new File(folder, 'index.json');
  const ensureFolder = () => folder.create({ idempotent: true, intermediates: true });
  return {
    readIndex: () => index.exists ? index.textSync() : null,
    writeIndex(json) {
      // Keep the small index synchronous so a background flush finishes before suspension.
      ensureFolder();
      const tmp = new File(folder, 'next.json');
      tmp.writeSync(json);
      tmp.moveSync(index, { overwrite: true });
    },
    locate(id, ext) {
      const file = new File(folder, id + '.' + ext);
      return file.exists ? { uri: file.uri, size: file.size } : null;
    },
    async copy(item) {
      ensureFolder();
      const file = new File(folder, item.id + '.' + item.ext);
      try {
        if (item.uri.startsWith('data:')) {
          await file.write(await readAttachment(item), { encoding: 'base64' });
        } else {
          await new File(item.uri).copy(file);
        }
        return file.uri;
      } catch {
        if (file.exists) file.delete();
        throw new Error('Could not save the attachment. Check free space on the phone.');
      }
    },
    remove(item) {
      const file = new File(item.uri);
      if (file.exists) file.delete();
    },
    dispose() {
      if (folder.exists) folder.delete();
    },
  };
}

export function createDrafts(scope: string) {
  return new DraftStore(scope && Platform.OS !== 'web' ? phoneFiles(scope) : undefined);
}

export function useDraft(drafts: DraftStore, key: string) {
  const [id, setId] = useState(key);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(id));
  const warning = useSyncExternalStore(drafts.subscribe, () => drafts.warning);
  useEffect(() => {
    const sub = AppState.addEventListener('change', drafts.flush);
    return () => { sub.remove(); drafts.flush(); };
  }, [drafts]);

  return {
    draft: draft.text, attachments: draft.attachments, warning,
    sent(createdId: string) {
      drafts.sent(id, draft, createdId);
      if (!id) setId(createdId);
    },
    setDraft: (text: string) => drafts.setText(id, text),
    append: (items: Attachment[], current: () => boolean) => drafts.append(id, items, current),
    remove: (attachmentId: string) => drafts.remove(id, attachmentId),
  };
}
