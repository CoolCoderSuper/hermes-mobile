import assert from 'node:assert/strict';
import test from 'node:test';
import { messageDate, transcriptRows } from '../src/transcriptRows.ts';

test('honor the gateway display projection and hide internal content', () => {
  const rows = transcriptRows([
    { role: 'user', content: [{ text: 'Screenshot' }, { type: 'image_url', url: 'private' }] },
    { role: 'assistant', text: 'raw', display_content: '' },
    { role: 'assistant', display_kind: 'hidden', text: 'hidden' },
    { role: 'tool', display_kind: 'internal', name: 'internal' },
    { role: 'assistant', display_content: 'Visible', text: 'raw' },
  ]);
  assert.deepEqual(rows.map(row => row.text), ['Screenshot\n[Image]', 'Visible']);
});

test('group tool activity and commentary before the answer, including work still in progress', () => {
  const rows = transcriptRows([
    { role: 'user', text: 'Review', timestamp: 10 },
    { role: 'tool', name: 'Search', context: 'files', timestamp: 11 },
    { role: 'assistant', display_commentary: ['Found two files'], text: 'Done', timestamp: 14 },
    { role: 'tool', name: 'Notify', timestamp: 15 },
  ]);
  assert.deepEqual(rows.map(row => row.role), ['user', 'work', 'assistant', 'work']);
  assert.equal(rows[1].duration, 4);
  assert.deepEqual(rows[1].entries, [{ text: 'Search', context: 'files' }, { text: 'Found two files' }]);
  assert.equal(rows[3].duration, 1);
});

test('ignore invalid dates and decode both Hermes timestamp formats', () => {
  assert.equal(messageDate(null), null);
  assert.equal(messageDate('bad date'), null);
  assert.deepEqual(messageDate(1735689600), messageDate('2025-01-01T00:00:00Z'));
});
