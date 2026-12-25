import { loadConfig } from './config.mjs';
import { matchRoutes, isDiscussionPrompt } from './matcher.mjs';
import { formatOutput, normalizeInput } from './adapters.mjs';
import { withSession, statePathFor } from './state.mjs';

export { loadConfig, matchRoutes, isDiscussionPrompt, formatOutput };

function render(config, matched) {
  if (!matched.length) return '';
  const header = config.reminderHeader ?? '[agent-skill-router] Matched on-demand skills. Read if relevant:';
  return [header, ...matched.map(({ route, hits }) => {
    const note = route.extraNote ? ' — ' + route.extraNote : '';
    return '- ' + (route.label || route.id) + ' (' + hits.join(', ') + ') → ' + route.skillPath + note;
  })].join('\n');
}

export function routePrompt(payload, options = {}) {
  const input = normalizeInput(payload, options.adapter);
  const { adapter, text, sessionId } = input;
  const empty = () => formatOutput(adapter, [], '');
  if (!text) return empty();
  const config = loadConfig(options.config, { cwd: payload.cwd });
  if (text.length < config.minInputLength || !config.maxInjectPerTurn) return empty();

  const discussion = isDiscussionPrompt(text, config);
  const select = injected => matchRoutes(config, text, injected, discussion);
  const matched = !discussion && sessionId && !options.lookup
    ? withSession(statePathFor(config.configPath, options.state), input, config, select)
    : select();
  return formatOutput(adapter, matched, render(config, matched), options.codexFormat);
}
