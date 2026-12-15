import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingQuestions, submittedAnswers } from '../src/clarification.ts';

const questions = [
  { qid: 'q0', question: 'Where?', choices: null },
  { qid: 'q1', question: 'Which?', choices: ['Red', 'Blue'], multi_select: true },
];

test('clarify submits mixed answers as strings in gateway format', () => {
  const pending = pendingQuestions({ questions });
  assert.deepEqual(pending, questions);
  assert.equal(submittedAnswers(pending, { q0: { text: 'home' } }), null);
  assert.equal(submittedAnswers(pending, { q0: { text: ' ' }, q1: { selected: ['Red'] } }), null);
  assert.deepEqual(submittedAnswers(pending, {
    q0: { text: ' home ' }, q1: { selected: ['Blue', 'Red'], text: ' Green ' },
  }), { q0: 'home', q1: '["Red","Blue","Green"]' });
});

test('replayed clarify leaves locked and skipped answers alone', () => {
  for (const locked of [null, 'home']) {
    const pending = pendingQuestions({ questions, answers: { q0: locked } });
    assert.deepEqual(submittedAnswers(pending, {
      q0: { text: 'stale' }, q1: { selected: ['Blue'], text: 'Blue' },
    }), { q1: '["Blue"]' });
  }
  assert.equal(pendingQuestions({ questions: [questions[0], questions[0]] }), null);
});
