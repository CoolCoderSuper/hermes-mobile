import type { ServerRequest, Snapshot } from './gateway';

// The default gateway sends one event per question. Batch-capable submitters
// can instead send a JSON-RPC request, which already has a questions array.
export function clarificationPrompt(data: Record<string, unknown>, generation: number): ServerRequest | undefined {
  const { prompt_id, question, choices, multi_select, execution_generation = generation } = data;
  if (typeof prompt_id !== 'string' || !prompt_id || typeof question !== 'string' ||
      typeof execution_generation !== 'number' || execution_generation < generation) return;
  return {
    id: 'clarify:' + prompt_id, method: 'clarify',
    prompt: { prompt_id, execution_generation },
    params: { questions: [{ qid: 'q0', question, choices, multi_select }] },
  };
}

export function snapshotRequests(snapshot: Snapshot) {
  const requests = [...snapshot.open_requests ?? []];
  for (const item of snapshot.prompts ?? []) {
    if (item.kind !== 'clarify') continue;
    const request = clarificationPrompt(item, snapshot.execution_generation);
    if (request) requests.push(request);
  }
  return requests;
}

type Question = { qid: string; question: string; choices?: string[] | null; multi_select?: boolean };
export type DraftAnswers = Record<string, { text?: string; selected?: string[] }>;

function isQuestion(value: unknown): value is Question {
  if (!value || typeof value !== 'object') return false;
  const { qid, question, choices, multi_select } = value as Record<string, unknown>;
  return typeof qid === 'string' && !!qid.trim() && !Object.hasOwn(Object.prototype, qid) &&
    typeof question === 'string' && !!question.trim() && (multi_select == null || typeof multi_select === 'boolean') &&
    (choices == null || (Array.isArray(choices) && choices.every(choice => typeof choice === 'string')));
}

export function pendingQuestions({ questions, answers }: Record<string, unknown>) {
  if (!Array.isArray(questions) || !questions.length || !questions.every(isQuestion) ||
      new Set(questions.map(q => q.qid)).size !== questions.length) return null;
  // A replay includes locked answers, including null for a skipped question.
  return questions.filter(q => !Object.hasOwn(answers ?? {}, q.qid));
}

export function submittedAnswers(questions: Question[], drafts: DraftAnswers) {
  const answers: Record<string, string> = {};
  for (const { qid, multi_select, choices } of questions) {
    const { text, selected } = drafts[qid] ?? {};
    const typed = text?.trim() ?? '';
    if (multi_select) {
      const values = new Set(choices?.filter(choice => selected?.includes(choice)));
      if (typed) values.add(typed);
      if (!values.size) return null;
      // The gateway expects a string even for a list of labels.
      answers[qid] = JSON.stringify([...values]);
    } else {
      if (!typed) return null;
      answers[qid] = typed;
    }
  }
  return answers;
}
