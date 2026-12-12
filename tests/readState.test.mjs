import assert from 'node:assert/strict';
import test from 'node:test';
import { updateReadState } from '../src/readState.ts';

const start = { since: 100, markers: new Map() };
const row = { session_id: 'one', resolved_id: 'current', last_active_at: 99, message_count: 2, last_reply: 'First' };
const next = { ...row, last_active_at: 110, last_reply: 'Second', message_count: 4 };
const badge = state => state.markers.get('one').unread;

test('existing history starts read and searching does not clear an unseen reply', () => {
  const original = updateReadState(start, [row], null);
  assert.equal(badge(original), false);
  const changed = updateReadState(original, [next], null);
  assert.equal(badge(changed), true);
  assert.equal(badge(updateReadState(changed, [], null)), true);
  assert.equal(badge(updateReadState(changed, [next], 'current')), false);
  assert.equal(badge(updateReadState(changed, [], 'one')), false);
});

test('ignore title edits and outgoing messages, catch new and repeated replies', () => {
  const initial = updateReadState(start, [row], null);
  const renamed = updateReadState(initial, [{ ...row, title: 'Revised', last_active_at: 109 }], null);
  assert.equal(badge(renamed), false);
  assert.equal(badge(updateReadState(initial, [{ ...row, message_count: 3, last_active_at: 111 }], null)), false);
  assert.equal(badge(updateReadState(initial, [{ ...row, message_count: 4, last_active_at: 111 }], null)), true);
  assert.equal(badge(updateReadState(start, [next], null)), true);
  assert.equal(badge(updateReadState(initial, [next], 'one')), false);
});

test('an intermediate poll after sending does not hide an identical reply', () => {
  const first = updateReadState(start, [row], null);
  const sent = updateReadState(first, [{ ...row, message_count: 3, last_active_at: 110 }], null);
  assert.equal(badge(sent), false);
  const reply = { ...row, message_count: 4, last_active_at: 112 };
  const received = updateReadState(sent, [reply], null);
  assert.equal(badge(received), true);
  const opened = updateReadState(received, [reply], 'one');
  assert.equal(badge(opened), false);
  assert.equal(updateReadState(opened, [reply], null), opened);
});

test('a stale list cannot mark a previously read conversation unread again', () => {
  const opened = updateReadState(start, [next], 'one');
  const refreshed = updateReadState(opened, [row], null);
  assert.equal(refreshed, opened);
  assert.equal(badge(updateReadState(refreshed, [next], null)), false);
});

test('filling in missing session metadata does not count as a reply', () => {
  const missingCount = updateReadState(start, [{ ...row, message_count: undefined }], null);
  assert.equal(badge(updateReadState(missingCount, [row], null)), false);
  const missingText = updateReadState(start, [{ ...row, last_reply: null }], null);
  assert.equal(badge(updateReadState(missingText, [row], null)), false);
  assert.equal(badge(updateReadState(missingText, [next], null)), true);
});
