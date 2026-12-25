export const adapters = ['auto', 'antigravity', 'claude-code', 'codex', 'generic'];

export function detectAdapter(payload) {
  const has = key => Object.hasOwn(payload, key);
  if (has('hook_event_name') || has('event')
      || (has('prompt') && ['turn_id', 'session_id', 'sessionId'].some(has))) {
    return has('turn_id') ? 'codex' : 'claude-code';
  }
  return has('lastUserInput') || has('conversationId') ? 'antigravity' : 'generic';
}

function identifier(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

export function normalizeInput(payload, adapter = 'auto') {
  if (adapter === 'auto') adapter = detectAdapter(payload);
  let text, session, event;
  if (adapter === 'antigravity') {
    text = payload.lastUserInput;
    session = payload.conversationId;
  } else if (adapter === 'generic') {
    text = payload.prompt ?? payload.input ?? payload.lastUserInput;
    session = payload.conversationId ?? payload.session_id ?? payload.sessionId;
  } else {
    text = payload.prompt ?? payload.lastUserInput;
    session = payload.session_id ?? payload.sessionId ?? payload.conversationId;
    event = payload.hook_event_name ?? payload.event;
  }
  return {
    adapter,
    text: typeof text === 'string' && (!event || event === 'UserPromptSubmit') ? text.trim() : '',
    sessionId: identifier(session),
    turnId: identifier(payload.turn_id),
  };
}

export function formatOutput(adapter, matched, reminder, codexFormat = 'additional-context') {
  if (adapter === 'generic') return { matched, reminder };
  if (!matched.length) return {};
  if (adapter === 'antigravity') {
    return { injectSteps: [{ systemMessage: { systemMessage: reminder } }] };
  }
  if (adapter === 'codex' && codexFormat === 'system-message') return { systemMessage: reminder };
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: reminder } };
}
