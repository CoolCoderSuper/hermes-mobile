import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilitiesFor, filterModels, modelEfforts, modelVariant } from '../src/modelOptions.ts';

const provider = {
  slug: 'local', name: 'Local models', aliases: ['local-proxy'],
  models: ['other', 'vendor/large', 'vendor/large-fast', 'vendor/large-900k'],
  capabilities: {
    'vendor/large': { reasoning_efforts: ['high', 'low'], can_disable_reasoning: false },
    'vendor/large-900k': { context_window: 921600 },
  },
};

test('model search matches provider and model words and sorts the selected model first', () => {
  const current = { model: 'large', provider: 'local-proxy' };
  const remote = { slug: 'remote', name: 'Hosted', models: ['large'] };
  const results = filterModels([remote, provider], current, ' LARGE  ');
  assert.equal(results[0].model, 'vendor/large');
  assert.equal(results.filter(item => item.selected).length, 1);
  const filtered = filterModels([remote, provider], current, 'models FAST');
  assert.deepEqual(filtered.map(item => item.model), ['vendor/large-fast']);
});

test('ambiguous vendor IDs do not select an unrelated model', () => {
  const models = ['one/large', 'two/large'];
  const current = { model: 'large', provider: 'local' };
  assert.ok(filterModels([{ ...provider, models }], current, '').every(item => !item.selected));
});

test('reasoning levels and context variants follow the selected provider', () => {
  assert.deepEqual(modelEfforts(capabilitiesFor(provider, 'large')), {
    levels: ['low', 'high'], canDisable: false,
  });
  assert.equal(modelEfforts({ reasoning: false }), undefined);
  assert.equal(modelVariant(provider, 'large-fast', '-fast').choice.model, 'vendor/large');
  const variant = modelVariant(provider, 'large-fast', '-900k');
  assert.equal(variant.contextWindow, 921600);
  assert.equal(variant.choice.model, 'vendor/large-900k');
});
