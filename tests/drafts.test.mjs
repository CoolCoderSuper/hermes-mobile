import assert from 'node:assert/strict';
import test from 'node:test';
import { DraftStore } from '../src/draftStore.ts';

const active = () => true;
const photo = { id: 'aa', ext: 'jpg', uri: 'camera://aa' };
const notes = { id: 'bb', ext: 'bin', name: 'notes.txt', size: 123, uri: 'picker://bb' };

function storage() {
  const files = new Map();
  return {
    index: null,
    files,
    readIndex() { return this.index; },
    writeIndex(json) { this.index = json; },
    locate(id) { return files.get(id); },
    async copy(item) {
      const uri = 'private://' + item.id;
      files.set(item.id, { uri, size: item.size ?? 12 });
      return uri;
    },
    remove(item) {
      assert.equal(item.uri, 'private://' + item.id);
      files.delete(item.id);
    },
    dispose() { files.clear(); this.index = null; },
  };
}

test('publish an attachment only once its copy finishes and keep edits made during the copy', async () => {
  const files = storage();
  const drafts = new DraftStore(files);
  const copy = files.copy.bind(files);
  const pending = Promise.withResolvers();
  files.copy = async item => { await pending.promise; return copy(item); };
  const adding = drafts.append('a', [photo, notes], active);
  drafts.setText('a', 'Updated caption');
  drafts.flush();
  assert.equal(drafts.read('a').attachments.length, 0);
  assert.equal(new DraftStore(files).read('a').attachments.length, 0);
  pending.resolve();
  assert.equal(await adding, true);
  const restored = new DraftStore(files);
  assert.equal(restored.read('a').text, 'Updated caption');
  assert.deepEqual(restored.read('a').attachments, [
    { ...photo, uri: 'private://aa' }, { ...notes, uri: 'private://bb' },
  ]);
  assert.equal(restored.hasDrafts(), true);
});

test('discard unfinished selections on navigation or copy failure', async () => {
  const files = storage();
  const drafts = new DraftStore(files);
  assert.equal(await drafts.append('a', [photo], () => !files.files.size), false);
  assert.equal(files.files.size, 0);
  const copy = files.copy.bind(files);
  files.copy = async item => {
    if (item === notes) throw new Error('No free space');
    return copy(item);
  };
  await assert.rejects(drafts.append('a', [photo, notes], active), /No free space/);
  assert.equal(drafts.hasDrafts(), false);
  assert.equal(files.files.size, 0);
  assert.equal(files.index, null);
});

test('a first send migrates further edits and keeps only unsent files', async () => {
  const files = storage();
  const drafts = new DraftStore(files);
  drafts.setText('', 'Sent caption');
  await drafts.append('', [photo], active);
  const sent = drafts.read('');
  drafts.setText('', 'Next message');
  await drafts.append('', [notes], active);
  drafts.sent('', sent, 'created');
  const restored = new DraftStore(files);
  assert.deepEqual(restored.read(''), { text: '', attachments: [] });
  assert.equal(restored.read('created').text, 'Next message');
  assert.deepEqual(restored.read('created').attachments, [{ ...notes, uri: 'private://bb' }]);
  assert.deepEqual([...files.files.keys()], ['bb']);
  restored.sent('created', restored.read('created'), 'created');
  assert.equal(restored.hasDrafts(), false);
  assert.equal(files.files.size, 0);
});

test('keep referenced files until a failed index write can be retried', async () => {
  const files = storage();
  const drafts = new DraftStore(files);
  await drafts.append('a', [photo], active);
  const writeIndex = files.writeIndex;
  files.writeIndex = () => { throw new Error('Storage full'); };
  drafts.remove('a', photo.id);
  assert.match(drafts.warning, /save drafts/);
  assert.equal(new DraftStore(files).read('a').attachments.length, 1);
  files.writeIndex = writeIndex;
  drafts.flush();
  assert.equal(drafts.warning, '');
  assert.equal(new DraftStore(files).hasDrafts(), false);
  assert.equal(files.files.size, 0);
});

test('recover valid drafts even if a nearby record is broken or a file disappeared', async () => {
  const files = storage();
  await files.copy(photo);
  files.index = JSON.stringify([
    null, ['bad', { text: 7 }],
    ['a', { text: 'Hello', images: [photo, null, notes, { id: '../aa', ext: 'jpg' }] }],
    ['b', { text: 'Still here' }],
  ]);
  const drafts = new DraftStore(files);
  assert.match(drafts.warning, /missing/);
  assert.equal(drafts.read('a').attachments.length, 1);
  assert.equal(drafts.read('b').text, 'Still here');
  assert.equal(drafts.read('bad').text, '');
});
