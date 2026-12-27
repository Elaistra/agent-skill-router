import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { routePrompt } from '../src/index.mjs';
import { saveState } from '../src/state.mjs';
import { spawn } from 'node:child_process';
import { cli, fixture, read, routes } from './helpers.mjs';

function setup(t, adapter = 'generic') {
  const f = fixture(t);
  const data = { ...routes('a', 'b', 'c'), maxInjectPerTurn: 1 };
  f.write(data);
  const ask = (text, extra = {}) => routePrompt({
    prompt: text, lastUserInput: text, session_id: 's', conversationId: 's', ...extra,
  }, { config: f.config, state: f.state, adapter });
  return { ...f, data, ask };
}

test('without a session even identical turn IDs never read or persist state', t => {
  const { config, state } = setup(t);
  for (const adapter of ['generic', 'codex', 'claude-code', 'antigravity', 'auto']) {
    const request = () => routePrompt({ prompt: 'ui', lastUserInput: 'ui', turn_id: 't' }, { config, state, adapter });
    const first = request();
    assert.notDeepEqual(first, {});
    assert.deepEqual(request(), first);
    assert.equal(fs.existsSync(path.dirname(state)), false);
  }
});

test('discussion and review exceptions leave both absent and existing state alone', t => {
  const { ask, state, data, write } = setup(t);
  for (const text of ['先聊 ui', "don't edit yet ui"]) {
    assert.deepEqual(ask(text), { matched: [], reminder: '' });
  }
  assert.equal(fs.existsSync(state), false);
  data.routes[1].allowInDiscussion = true;
  write(data);
  assert.equal(ask('只读盘点 ui').matched[0].route.id, 'b');
  assert.equal(fs.existsSync(state), false);
  assert.equal(ask('先别动原件，写个 UI 草稿').matched[0].route.id, 'a');
  const before = fs.readFileSync(state);
  assert.equal(ask('read-only audit ui').matched[0].route.id, 'b');
  assert.deepEqual(fs.readFileSync(state), before);
  assert.equal(ask('ui').matched[0].route.id, 'b');
});

test('turn ID suppresses changed input, new turns deduplicate before limiting', t => {
  const { ask, state } = setup(t, 'codex');
  const turn = turn_id => ({ turn_id });
  assert.match(ask('ui', turn('1')).hookSpecificOutput.additionalContext, /- a /);
  assert.deepEqual(ask('design', turn('1')), {});
  assert.match(ask('ui', turn('2')).hookSpecificOutput.additionalContext, /- b /);
  assert.match(ask('ui', turn('3')).hookSpecificOutput.additionalContext, /- c /);
  assert.deepEqual(ask('ui', turn('4')), {});
  assert.deepEqual(read(state).conversations.s.injectedIds, ['a', 'b', 'c']);
  assert.match(ask('ui', { session_id: 'other' }).hookSpecificOutput.additionalContext, /- a /);
});

for (const adapter of ['claude-code', 'codex', 'generic']) {
  test(adapter + ' allows identical text without turn ID across submits', t => {
    const { ask, state } = setup(t, adapter);
    ask('ui');
    ask('ui');
    assert.deepEqual(read(state).conversations.s.injectedIds, ['a', 'b']);
  });
}

test('only Antigravity deduplicates by hash, and explicit turn IDs take precedence', t => {
  const { ask, state } = setup(t, 'antigravity');
  assert.ok(ask('ui').injectSteps);
  assert.deepEqual(ask(' ui '), {});
  assert.ok(read(state).conversations.s.lastInputHash);
  assert.ok(ask('ui', { turn_id: '1' }).injectSteps);
  assert.deepEqual(ask('design', { turn_id: '1' }), {});
  assert.ok(ask('ui', { turn_id: '2' }).injectSteps);
  assert.deepEqual(read(state).conversations.s.injectedIds, ['a', 'b', 'c']);
});

test('TTL prunes old and invalid sessions and resets expired injected IDs', t => {
  const { ask, state, write, data } = setup(t);
  write({ ...data, stateTtlDays: 1 });
  const old = { updatedAt: Date.now() - 2 * 86400000, injectedIds: ['a'] };
  const kept = { updatedAt: Date.now(), injectedIds: ['b'] };
  write({ conversations: { s: old, expired: old, kept, bad: null } }, state);
  assert.equal(ask('ui').matched[0].route.id, 'a');
  const { conversations } = read(state);
  assert.deepEqual(Object.keys(conversations).sort(), ['kept', 's']);
  assert.deepEqual(conversations.kept, kept);
});

test('corrupt JSON recovers, including sessions named like prototype keys', t => {
  const { ask, state, write } = setup(t);
  write({}, state);
  fs.writeFileSync(state, '{');
  for (const conversationId of ['__proto__', 'constructor']) {
    assert.equal(ask('ui', { conversationId }).matched[0].route.id, 'a');
    assert.equal(ask('ui', { conversationId }).matched[0].route.id, 'b');
    assert.deepEqual(read(state).conversations[conversationId].injectedIds, ['a', 'b']);
  }
});

test('atomic replacement is private and a serialization failure preserves the original', t => {
  const { state } = fixture(t);
  const dir = path.dirname(state);
  saveState(state, { version: 1 });
  saveState(state, { version: 2 });
  if (process.platform !== 'win32') assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  let temporary;
  const broken = { toJSON() {
    temporary = fs.readdirSync(dir).find(name => name.endsWith('.tmp'));
    throw new Error('injected failure');
  } };
  assert.throws(() => saveState(state, broken), /injected failure/);
  assert.match(temporary, new RegExp('^session\\.json\\.' + process.pid + '\\.[a-f0-9]{12}\\.tmp$'));
  assert.deepEqual(read(state), { version: 2 });
  assert.deepEqual(fs.readdirSync(dir), [path.basename(state)]);
});

test('refuse symlinks, including Windows junctions, without blocking a reminder', t => {
  const { dir, state, ask } = setup(t);
  fs.mkdirSync(path.dirname(state));
  const target = path.join(dir, 'target');
  const windows = process.platform === 'win32';
  if (windows) fs.mkdirSync(target);
  fs.symlinkSync(target, state, windows ? 'junction' : 'file');
  assert.throws(() => saveState(state, {}), /symlink/);
  assert.equal(ask('ui').matched[0].route.id, 'a');
  assert.ok(fs.lstatSync(state).isSymbolicLink());
  if (windows) assert.deepEqual(fs.readdirSync(target), []);
  else assert.equal(fs.existsSync(target), false);
});

test('state path precedence and normalized config hashing under the system temp root', t => {
  const { dir, config, run, write, state } = fixture(t);
  write(routes('a'));
  const body = JSON.stringify({ prompt: 'ui', session_id: 's' });
  const alternate = path.join(dir, 'alternate.json');
  const env = { AGENT_SKILL_ROUTER_STATE: alternate };
  const physical = fs.realpathSync(config);
  const normal = process.platform === 'win32' ? physical.toLowerCase() : physical;
  const digest = createHash('sha1').update(normal).digest('hex');
  const expected = path.join(dir, 'agent-skill-router', digest + '.state.json');
  assert.equal(run(['--state', state], body, env).status, 0);
  assert.ok(fs.existsSync(state));
  assert.equal(fs.existsSync(alternate), false);
  assert.equal(run([], body, env).status, 0);
  assert.ok(fs.existsSync(alternate));
  assert.equal(fs.existsSync(expected), false);
  assert.equal(run([], body).status, 0);
  assert.deepEqual(read(expected).conversations.s.injectedIds, ['a']);
});

test('config directory aliases share one default session history', t => {
  const { dir, config, run, write } = fixture(t);
  const actual = path.join(dir, 'project');
  const alias = path.join(dir, 'workspace');
  write(routes('a'), path.join(actual, path.basename(config)));
  fs.symlinkSync(actual, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const submit = cwd => JSON.parse(run([], JSON.stringify({
    cwd, prompt: 'ui', session_id: 'same-session',
  })).stdout);
  assert.ok(submit(alias).hookSpecificOutput);
  assert.deepEqual(submit(actual), {});
  assert.equal(fs.readdirSync(path.join(dir, 'agent-skill-router')).length, 1);
});

test('a state path through a directory alias cannot overwrite a skill', t => {
  const { dir, config, data, write } = setup(t);
  const project = path.join(dir, 'project');
  const alias = path.join(dir, 'alias');
  const skill = path.join(project, 'SKILL.md');
  data.routes[0].skillPath = skill;
  write(data);
  write({ conversations: {} }, skill);
  fs.symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const state = path.join(alias, 'SKILL.md');
  const before = fs.readFileSync(skill);
  const response = routePrompt({ prompt: 'ui', session_id: 'one' }, { config, state });
  assert.ok(response.hookSpecificOutput);
  assert.deepEqual(fs.readFileSync(skill), before);
  assert.equal(fs.existsSync(state + '.lock'), false);
});

test('a mistaken state path cannot replace the config, skill or unrelated files', t => {
  const { dir, config, data, write } = setup(t);
  const skill = path.join(dir, 'SKILL.md');
  const unrelated = path.join(dir, 'project.json');
  const history = path.join(dir, 'history.json');
  const text = path.join(dir, 'notes.txt');
  data.routes[0].skillPath = skill;
  write(data);
  write({ conversations: {} }, skill);
  write({ project: true }, unrelated);
  write({ conversations: { chat1: { messages: ['keep me'] } } }, history);
  fs.writeFileSync(text, 'preserve me');
  for (const state of [config, skill, unrelated, text, history]) {
    const before = fs.readFileSync(state);
    const response = routePrompt({ prompt: 'ui', session_id: 'one' }, { config, state });
    assert.ok(response.hookSpecificOutput);
    assert.deepEqual(fs.readFileSync(state), before);
    assert.equal(fs.existsSync(state + '.lock'), false);
  }
});

test('concurrent hook processes keep each session and clean up the lock', async t => {
  const { config, state, dir } = setup(t);
  const ids = Array.from({ length: 5 }, (_, i) => 'session-' + i);
  await Promise.all(ids.map(session_id => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, '--config', config, '--state', state], {
      cwd: dir, stdio: ['pipe', 'ignore', 'inherit'], timeout: 10000,
    });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('Exit ' + code)));
    child.stdin.end(JSON.stringify({ prompt: 'ui', session_id }));
  })));
  assert.deepEqual(Object.keys(read(state).conversations).sort(), ids);
  assert.deepEqual(fs.readdirSync(path.dirname(state)), [path.basename(state)]);
});

test('an old directory or unrelated file at the lock path cannot stall a hook', t => {
  const { state, run } = setup(t);
  const lock = state + '.lock';
  const past = new Date(Date.now() - 60000);
  const submit = () => {
    fs.utimesSync(lock, past, past);
    const result = run(['--state', state], JSON.stringify({ prompt: 'ui', session_id: 's' }));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(result.stdout).hookSpecificOutput);
    assert.equal(fs.existsSync(state), false);
  };
  fs.mkdirSync(lock, { recursive: true });
  submit();
  fs.rmdirSync(lock);
  fs.writeFileSync(lock, 'unrelated');
  submit();
  assert.equal(fs.readFileSync(lock, 'utf8'), 'unrelated');
});

test('stale lock files are recovered automatically instead of permanently disabling state', t => {
  const { ask, state } = setup(t);
  fs.mkdirSync(path.dirname(state), { recursive: true });
  const lock = state + '.lock';
  fs.writeFileSync(lock, '');
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(lock, past, past);
  assert.equal(ask('ui').matched[0].route.id, 'a');
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(read(state).conversations.s.injectedIds, ['a']);
});
