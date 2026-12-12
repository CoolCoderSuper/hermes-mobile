import type { Gateway } from './gateway';

export type Attachment = { id: string; uri: string } & (
  | { ext: 'bin'; name: string; size: number }
  | { ext: string; name?: undefined; size?: undefined }
);

export const maxAttachments = 10;
export const maxBytes = 10 * 1024 * 1024;
export const countLimitMessage = 'You can attach up to 10 files and photos per message.';

export function documentName(name: string) {
  const cleaned = name.split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') throw new Error('Choose a file with a valid name.');
  return cleaned;
}

export function checkSize(size: number) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Could not read the file size.');
  if (size === 0) throw new Error('This file is empty.');
  if (size > maxBytes) throw new Error('Choose a smaller file. The limit is 10 MB per attachment.');
}

export function imageExtension(value: string) {
  const ext = value.toLowerCase().replace(/^\./, '');
  if (ext === 'jpeg') return 'jpg';
  if (ext === 'jpg' || ext === 'png' || ext === 'gif' || ext === 'webp') return ext;
  throw new Error('This image format is unsupported.');
}

export function dataImageExtension(uri: string) {
  const match = /^data:image\/(\w+);base64,/i.exec(uri);
  if (!match) throw new Error('This image format is unsupported.');
  const padding = uri.endsWith('==') ? 2 : uri.endsWith('=') ? 1 : 0;
  checkSize((uri.length - match[0].length) * 3 / 4 - padding);
  return imageExtension(match[1]);
}

export function sizeLabel(size: number) {
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return Math.ceil(size / 1024) + ' KB';
  return (size / 1024 / 1024).toFixed(1) + ' MB';
}

// Hermes accepts images as explicit attachment records. Documents use the
// gateway's quoted @file reference inside the prompt, never a phone path.
export async function stageAttachments(
  client: Pick<Gateway, 'call'>, sessionId: string, text: string, items: Attachment[],
  bytes: (item: Attachment) => Promise<string>, current: () => boolean,
) {
  const refs: string[] = [];
  const images: { path: string; mime: string }[] = [];
  for (const item of items) {
    if (!current()) return;
    const data = await bytes(item);
    if (!current()) return;
    if (item.name) {
      const result = await client.call<{ attached: boolean; ref_text: string }>('file.attach', {
        session_id: sessionId, name: item.name, data_url: 'data:application/octet-stream;base64,' + data,
      }, 60_000);
      if (!result?.attached || typeof result.ref_text !== 'string' || !/^@file:[^\r\n]+$/.test(result.ref_text)) {
        throw new Error('Hermes could not attach ' + item.name + '.');
      }
      refs.push(result.ref_text);
    } else {
      const upload = await client.call<{ attached: boolean; path: string; mime: string }>('image.attach_bytes', {
        session_id: sessionId, content_base64: data, ext: item.ext,
      }, 60_000);
      if (!upload?.attached || typeof upload.path !== 'string' || !upload.path ||
          typeof upload.mime !== 'string' || !upload.mime.startsWith('image/')) {
        throw new Error('Hermes could not attach the image.');
      }
      images.push({ path: upload.path, mime: upload.mime });
    }
  }
  if (!current()) return;
  return { text: [text, ...refs].filter(Boolean).join('\n'), ...(images.length && { attachments: images }) };
}
