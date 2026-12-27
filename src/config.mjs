import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isSkillFile } from './matcher.mjs';

export const configName = 'skill-routes.json';

export function findConfig(explicit, cwd) {
  const file = explicit || process.env.AGENT_SKILL_ROUTER_CONFIG;
  if (file) return path.resolve(file);
  for (const root of [cwd, process.cwd()]) {
    if (typeof root !== 'string' || !root) continue;
    for (const dir of ['.agents', '.']) {
      const candidate = path.resolve(root, dir, configName);
      if (isSkillFile(candidate)) return candidate;
    }
  }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim() !== '';
const words = list => Array.isArray(list) && list.length > 0 && list.every(nonempty);

function validateGuard(guard, errors) {
  if (guard === undefined || typeof guard === 'boolean') return;
  if (!record(guard)) return errors.push('discussionGuard must be a boolean or object');
  if (guard.enabled !== undefined && typeof guard.enabled !== 'boolean') {
    errors.push('discussionGuard.enabled must be boolean');
  }
  for (const key of ['blockPatterns', 'allowPatterns']) {
    if (guard[key] === undefined) continue;
    if (!Array.isArray(guard[key])) {
      errors.push(key + ' must be an array');
      continue;
    }
    for (const pattern of guard[key]) {
      try {
        if (!nonempty(pattern)) throw new Error();
        new RegExp(pattern, 'i');
      } catch {
        errors.push('Invalid regex in discussionGuard.' + key);
      }
    }
  }
}

function validateRoute(route, index, ids, errors) {
  const prefix = 'routes[' + index + '] ';
  if (!record(route)) return errors.push(prefix + 'must be an object');
  if (!nonempty(route.id)) {
    errors.push(prefix + 'missing id');
  } else {
    if (ids.has(route.id)) errors.push(prefix + 'duplicate id ' + route.id);
    ids.add(route.id);
  }
  if (!nonempty(route.skillPath)) errors.push(prefix + 'missing skillPath');
  for (const key of ['label', 'extraNote']) {
    if (route[key] !== undefined && typeof route[key] !== 'string') errors.push(prefix + key + ' must be a string');
  }
  if (route.allowInDiscussion !== undefined && typeof route.allowInDiscussion !== 'boolean') {
    errors.push(prefix + 'allowInDiscussion must be boolean');
  }
  if (route.anyOf !== undefined && !(Array.isArray(route.anyOf) && route.anyOf.every(nonempty))) {
    errors.push(prefix + 'anyOf must contain nonempty strings');
  }
  if (route.combo !== undefined && !(Array.isArray(route.combo) && route.combo.length && route.combo.every(words))) {
    errors.push(prefix + 'combo must contain nonempty keyword groups');
  }
  if (!route.anyOf?.length && !route.combo?.length) errors.push(prefix + 'needs anyOf or combo');
}

export function loadConfig(file, { cwd, check = false } = {}) {
  const configPath = findConfig(file, cwd);
  if (!configPath) throw new Error('Cannot find skill-routes.json. Run --init or specify --config.');
  const data = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  if (!record(data) || !Array.isArray(data.routes)) throw new Error('Expected a routes array');
  const errors = [];
  const { minInputLength = 2, maxInjectPerTurn = 2, stateTtlDays = 7, requireExistingSkill = true } = data;
  if (!Number.isInteger(minInputLength) || minInputLength < 1) errors.push('minInputLength must be an integer >= 1');
  if (!Number.isInteger(maxInjectPerTurn) || maxInjectPerTurn < 0) errors.push('maxInjectPerTurn must be an integer >= 0');
  if (!Number.isFinite(stateTtlDays) || stateTtlDays <= 0) errors.push('stateTtlDays must be positive');
  if (typeof requireExistingSkill !== 'boolean') errors.push('requireExistingSkill must be boolean');
  if (data.reminderHeader !== undefined && !nonempty(data.reminderHeader)) errors.push('Invalid reminderHeader');
  validateGuard(data.discussionGuard, errors);
  const ids = new Set();
  data.routes.forEach((route, index) => {
    validateRoute(route, index, ids, errors);
    if (!nonempty(route?.skillPath)) return;
    route.skillPath = path.resolve(path.dirname(configPath), route.skillPath);
    if (check && !isSkillFile(route.skillPath)) errors.push('skillPath is not a file: ' + route.skillPath);
  });
  if (errors.length) throw new Error(errors.join('\n'));
  return { ...data, configPath, minInputLength, maxInjectPerTurn, stateTtlDays, requireExistingSkill };
}
