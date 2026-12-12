import * as Clipboard from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { checkSize, countLimitMessage, dataImageExtension, documentName, imageExtension, maxAttachments } from './attachments';
import type { Attachment } from './attachments';
import { feedback } from './haptics';

type Options = {
  count: number;
  busy: boolean;
  current: () => boolean;
  append: (items: Attachment[], current: () => boolean) => Promise<boolean>;
  onAdded: () => void;
};

function image(uri: string): Attachment {
  const id = randomUUID();
  if (uri.startsWith('data:')) return { id, uri, ext: dataImageExtension(uri) };
  const file = new File(uri);
  checkSize(file.size);
  return { id, uri, ext: imageExtension(file.extension) };
}

export function useAttachments({ count, busy, current, append, onAdded }: Options) {
  const [attachmentError, setAttachmentError] = useState('');
  const [showCamera, setShowCamera] = useState(false);
  const [picking, setPicking] = useState(false);
  const loadingAttachment = useRef(false);
  const remaining = maxAttachments - count;

  async function pick(read: () => Promise<Attachment[] | null>) {
    if (loadingAttachment.current || busy || !current()) return;
    if (remaining <= 0) return setAttachmentError(countLimitMessage);
    loadingAttachment.current = true;
    setPicking(true);
    setAttachmentError('');
    try {
      const items = await read();
      if (!items?.length || !current()) return;
      if (items.length > remaining) return setAttachmentError(countLimitMessage);
      if (await append(items, current)) {
        feedback();
        onAdded();
      }
    } catch (error) {
      if (current()) setAttachmentError(error instanceof Error ? error.message : 'Could not add the attachment.');
    } finally {
      loadingAttachment.current = false;
      setPicking(false);
    }
  }

  function chooseFiles() {
    Keyboard.dismiss();
    void pick(async () => {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true, copyToCacheDirectory: true, base64: Platform.OS === 'web',
      });
      if (result.canceled) return null;
      return result.assets.map(asset => {
        const name = documentName(asset.name);
        const size = Platform.OS === 'web' ? asset.size ?? 0 : new File(asset.uri).size;
        checkSize(size);
        return { id: randomUUID(), uri: asset.base64 || asset.uri, ext: 'bin' as const, name, size };
      });
    });
  }

  function choosePhoto(camera: boolean) {
    Keyboard.dismiss();
    void pick(async () => {
      if (camera) {
        const { granted } = await ImagePicker.requestCameraPermissionsAsync();
        if (!granted) throw new Error('Allow camera access in phone settings to take a photo.');
        if (current()) setShowCamera(true);
        return null;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], quality: 0.88, base64: Platform.OS !== 'android',
        allowsMultipleSelection: remaining > 1, selectionLimit: remaining,
      });
      if (result.canceled) return null;
      return result.assets.map(asset => {
        if (Platform.OS === 'android') {
          // Expo compresses GIF, WebP and BMP to PNG but keeps the original filename.
          const file = new File(asset.uri);
          checkSize(file.size);
          const ext = /\.(png|webp|gif|bmp)$/i.test(file.extension) ? 'png' : 'jpg';
          return { id: randomUUID(), uri: file.uri, ext };
        }
        // iOS exports a JPEG even when the source file is HEIC. Web returns a blob URI.
        if (!asset.base64) throw new Error('Could not load the selected photo.');
        const type = Platform.OS === 'ios' ? 'jpeg' : asset.mimeType?.split('/')[1];
        return image('data:image/' + type + ';base64,' + asset.base64);
      });
    });
  }

  function pasteFromClipboard() {
    void pick(async () => {
      const content = await Clipboard.getImageAsync({ format: 'png' });
      if (!content) throw new Error('Copy an image first, then tap Paste.');
      return [image(content.data)];
    });
  }

  function addImages(uris: string[]) {
    if (uris.length > remaining) return setAttachmentError(countLimitMessage);
    void pick(async () => uris.map(image));
  }

  return {
    attachmentError, setAttachmentError, picking, loadingAttachment, showCamera, setShowCamera,
    chooseFiles, choosePhoto, pasteFromClipboard, addImages,
  };
}
