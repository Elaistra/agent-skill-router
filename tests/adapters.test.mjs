import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAdapter, normalizeInput } from '../src/adapters.mjs';
import { routePrompt } from '../src/index.mjs';
import { example } from './helpers.mjs';

test('auto uses own keys including falsy fields and prioritizes event envelopes', () => {
  for (const [input, expected] of [
    [{ lastUserInput: '' }, 'antigravity'], [{ conversationId: null }, 'antigravity'],
    [{ prompt: '', session_id: '' }, 'claude-code'], [{ prompt: '', sessionId: 0 }, 'claude-code'],
    [{ event: '', lastUserInput: '' }, 'claude-code'], [{ hook_event_name: null }, 'claude-code'],
    [{ prompt: '', turn_id: '' }, 'codex'], [{ event: '', turn_id: null }, 'codex'],
    [{ turn_id: '1' }, 'generic'], [{ prompt: 'UI' }, 'generic'],
    [Object.create({ lastUserInput: 'ui', event: 'prompt' }), 'generic'],
  ]) assert.equal(detectAdapter(input), expected);
});

test('Codex aliases and generic nullish precedence', () => {
  assert.deepEqual(normalizeInput({
    event: 'UserPromptSubmit', lastUserInput: ' ui ', conversationId: 'c', turn_id: 0,
  }, 'codex'), { adapter: 'codex', text: 'ui', sessionId: 'c', turnId: '0' });
  assert.equal(normalizeInput({ prompt: 'ui', sessionId: 's' }, 'codex').sessionId, 's');
  assert.equal(normalizeInput({ prompt: '', input: 'ignored' }, 'generic').text, '');
  assert.equal(normalizeInput({ prompt: null, input: 'ui', lastUserInput: 'other' }, 'generic').text, 'ui');
  assert.equal(normalizeInput({ conversationId: 'c', session_id: 's' }, 'generic').sessionId, 'c');
});

test('all response envelopes carry the same reminder, format override only affects Codex', () => {
  const call = (adapter, codexFormat) => routePrompt({ prompt: 'ui', lastUserInput: 'ui' },
    { config: example, adapter, codexFormat });
  const { matched, reminder } = call('generic');
  assert.equal(matched[0].route.id, 'review');
  assert.equal(matched[0].score, 10);
  assert.match(reminder, /^\[agent-skill-router\] Matched on-demand skills/);
  const standard = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: reminder } };
  assert.deepEqual(call('claude-code', 'system-message'), standard);
  assert.deepEqual(call('codex'), standard);
  assert.deepEqual(call('codex', 'system-message'), { systemMessage: reminder });
  const steps = { injectSteps: [{ systemMessage: { systemMessage: reminder } }] };
  assert.deepEqual(call('antigravity'), steps);
  assert.deepEqual(call('auto'), steps);
  assert.deepEqual(routePrompt({ input: 'xyz' }, { config: example }), { matched: [], reminder: '' });
  assert.deepEqual(routePrompt({ prompt: 'ui', hook_event_name: 'Stop' }, { config: example }), {});
});
