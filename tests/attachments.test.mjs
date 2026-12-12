import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSize, dataImageExtension, documentName, imageExtension, maxBytes, stageAttachments } from '../src/attachments.ts';

const file = { name: 'Meeting notes.pdf', ext: 'bin', uri: 'content://private/42' };
const jpeg = { ext: 'jpg', uri: 'file:///photos/100.jpg' };
const bytes = async item => item.name ? 'YWJj' : 'eHl6';
const active = () => true;

test('mixed sends use file references and explicit image records', async () => {
  const calls = [];
  const client = { call: async (method, params) => {
    calls.push([method, params]);
    if (method === 'file.attach') return { attached: true, ref_text: '@file:"attachments/Meeting notes 2.pdf"' };
    return { attached: true, path: '/staged/image.jpg', mime: 'image/jpeg' };
  } };
  const result = await stageAttachments(client, 's', 'Compare these', [file, jpeg], bytes, active);
  assert.deepEqual(result, {
    text: 'Compare these\n@file:"attachments/Meeting notes 2.pdf"',
    attachments: [{ path: '/staged/image.jpg', mime: 'image/jpeg' }],
  });
  assert.deepEqual(calls, [
    ['file.attach', { session_id: 's', name: file.name, data_url: 'data:application/octet-stream;base64,YWJj' }],
    ['image.attach_bytes', { session_id: 's', content_base64: 'eHl6', ext: 'jpg' }],
  ]);
});

test('a file can be sent with no caption, and an invalid receipt stops submission', async () => {
  const client = { call: async () => ({ attached: true, ref_text: '@file:notes.md' }) };
  const send = () => stageAttachments(client, 's', '', [file], bytes, active);
  assert.deepEqual(await send(), { text: '@file:notes.md' });
  client.call = async () => ({ attached: true, ref_text: '@file:notes.md\nextra' });
  await assert.rejects(send(), /could not attach/);
  client.call = async () => ({ attached: false });
  await assert.rejects(send(), /could not attach/);
});

test('cancel a stale upload before sending data to a different thread', async () => {
  const result = await stageAttachments({ call: assert.fail }, 's', '', [file], bytes, () => false);
  assert.equal(result, undefined);
});

test('drop the receipt if the thread changes during the last upload', async () => {
  let current = true;
  const client = { call: async () => {
    current = false;
    return { attached: true, ref_text: '@file:notes.md' };
  } };
  assert.equal(await stageAttachments(client, 's', '', [file], bytes, () => current), undefined);
});

test('validate image format and byte count before staging clipboard content', () => {
  assert.equal(imageExtension('.JPEG'), 'jpg');
  assert.equal(dataImageExtension('data:image/png;base64,AQ=='), 'png');
  assert.throws(() => dataImageExtension('data:image/svg+xml;base64,AQ=='), /unsupported/);
  assert.throws(() => dataImageExtension('data:image/jpeg;base64,'), /empty/);
  assert.throws(() => imageExtension('.bin'), /unsupported/);
});

test('document names are labels, never device paths', () => {
  assert.equal(documentName('some/folder/meeting notes.md'), 'meeting notes.md');
  assert.equal(documentName('notes\r\n.txt'), 'notes.txt');
  assert.throws(() => documentName('..'));
  assert.throws(() => checkSize(0));
  assert.throws(() => checkSize(-1));
  assert.throws(() => checkSize(Number.NaN));
  assert.doesNotThrow(() => checkSize(maxBytes));
  assert.throws(() => checkSize(maxBytes + 1));
});
