import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { example, fixture, read, root, routes } from './helpers.mjs';

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('init creates working files, never overwrites, check validates and lookup stays read-only', t => {
  const { run, dir, config, state, write } = fixture(t);
  assert.match(ok(run(['--init'])), /Created/);
  assert.deepEqual(read(config), read(example));
  assert.match(ok(run(['--check'])), /OK: 2 routes/);
  const skill = path.join(dir, read(config).routes[0].skillPath);
  fs.writeFileSync(skill, 'preserved');
  assert.equal(run(['--init']).status, 1);
  assert.equal(fs.readFileSync(skill, 'utf8'), 'preserved');
  assert.deepEqual(read(config), read(example));
  const lookup = () => ok(run(['--lookup', 'write a guide', '--state', state]));
  assert.match(lookup(), /Markdown editor/);
  assert.equal(fs.existsSync(path.dirname(state)), false);
  write({ conversations: { s: { updatedAt: 1, injectedIds: ['docs'] } } }, state);
  const before = fs.readFileSync(state);
  assert.match(lookup(), /Markdown editor/);
  assert.deepEqual(fs.readFileSync(state), before);
  assert.equal(fs.existsSync(path.join(dir, 'agent-skill-router')), false);
  assert.equal(ok(run(['--lookup', 'build'])), 'No matching skills.');
});

test('starter config keeps discussion reviews and defers editing reminders until execution', t => {
  const { run, state } = fixture(t);
  ok(run(['--init']));
  const submit = (prompt, turn_id) => JSON.parse(ok(run(['--state', state],
    JSON.stringify({ prompt, session_id: 'demo', turn_id }))));
  assert.match(submit('先别动，只聊聊 UI', 1).hookSpecificOutput.additionalContext, /UI review/);
  assert.deepEqual(submit('不可以写文档草稿', 2), {});
  assert.deepEqual(submit('just discussing Markdown', 3), {});
  assert.equal(fs.existsSync(state), false);
  assert.match(submit('帮我写文档草稿', 4).hookSpecificOutput.additionalContext, /Markdown editor/);
  assert.deepEqual(submit('帮我写文档草稿', 4), {});
});

test('bare init refuses a shadowed config, explicit init still chooses its own target', t => {
  const { run, config, dir } = fixture(t);
  const hidden = path.join(dir, '.agents', 'skill-routes.json');
  const external = path.join(dir, 'elsewhere', 'config.json');
  const env = { AGENT_SKILL_ROUTER_CONFIG: external };
  assert.equal(run(['--init'], '', env).status, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
  ok(run(['--init', '--config', hidden], '', env));
  const result = run(['--init']);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(hidden));
  assert.match(result.stderr, /--config/);
  assert.deepEqual(fs.readdirSync(dir), ['.agents']);
  ok(run(['--init', '--config', config]));
  assert.deepEqual(read(config), read(hidden));
  assert.equal(run(['--init', '--config', config]).status, 1);
});

test('explain distinguishes missing files, discussion, keyword misses and disabled routing', t => {
  const { run, state, write } = fixture(t);
  const explain = query => ok(run(['--lookup', query, '--explain', '--state', state]));
  assert.match(ok(run(['--help'])), /--explain/);
  for (const args of [[], ['--init'], ['--check']]) {
    assert.equal(run([...args, '--explain']).status, 1);
  }
  assert.match(explain(''), /empty/i);
  ok(run(['--init']));
  const discussion = explain('只讨论文档和 UI PRIVATE_MARKER');
  assert.match(discussion, /docs.*discussion/i);
  assert.match(discussion, /review.*selected/i);
  assert.doesNotMatch(discussion, /PRIVATE_MARKER/);
  assert.match(explain('build'), /no keyword/i);
  assert.match(explain('  文 '), /minInputLength=2/);
  assert.equal(fs.existsSync(path.dirname(state)), false);
  write({ conversations: { s: { updatedAt: Date.now(), injectedIds: ['docs'] } } }, state);
  const before = fs.readFileSync(state);
  const missing = routes('missing');
  write({ ...missing, requireExistingSkill: true });
  assert.match(explain('ui'), /missing.*skillPath.*SKILL\.md/);
  write({ ...missing, maxInjectPerTurn: 0 });
  assert.match(explain('ui'), /maxInjectPerTurn=0/);
  assert.deepEqual(fs.readFileSync(state), before);
});

test('explain uses lookup scores, stable ties and the same per-turn cap', t => {
  const { run, write } = fixture(t);
  const config = routes('z', 'a', 'last');
  config.routes[2].combo = [['ui', 'design']];
  write(config);
  const query = 'UI design';
  const lookup = ok(run(['--lookup', query]));
  const explanation = ok(run(['--lookup', query, '--explain']));
  assert.match(lookup, /- last .*\n- z /);
  assert.doesNotMatch(lookup, /- a /);
  assert.match(explanation, /last.*selected.*score=26.*ui\+design/);
  assert.match(explanation, /\bz\b.*selected.*score=20/);
  assert.match(explanation, /\ba\b.*maxInjectPerTurn=2.*score=20/);
  assert.deepEqual(explanation.split('\n').filter(line => line.includes(' — selected'))
    .map(line => line.split(' ')[0]), ['last', 'z']);
});

test('check reports independent schema and file failures', t => {
  const { run, write } = fixture(t);
  const good = { id: 'r', skillPath: example, anyOf: ['test'] };
  const base = { routes: [good] };
  for (const [overrides, pattern] of [
    [{ routes: [good, good] }, /duplicate id/i],
    [{ routes: [{ ...good, combo: [] }] }, /combo/],
    [{ routes: [{ ...good, combo: [[]] }] }, /combo/],
    [{ routes: [{ ...good, combo: [['']] }] }, /combo/],
    [{ routes: [{ ...good, anyOf: [''] }] }, /anyOf/],
    [{ routes: [{ ...good, allowInDiscussion: 'true' }] }, /allowInDiscussion/],
    [{ routes: [{ ...good, skillPath: '.' }] }, /skillPath/],
    [{ routes: [{ ...good, skillPath: 'absent' }] }, /skillPath/],
    [{ discussionGuard: { blockPatterns: ['['] } }, /regex/],
    [{ discussionGuard: { allowPatterns: ['('] } }, /regex/],
    [{ minInputLength: 0 }, /minInputLength/], [{ minInputLength: '1' }, /minInputLength/],
    [{ maxInjectPerTurn: -1 }, /maxInjectPerTurn/], [{ maxInjectPerTurn: 0.5 }, /maxInjectPerTurn/],
    [{ requireExistingSkill: 1 }, /requireExistingSkill/], [{ stateTtlDays: 0 }, /stateTtlDays/],
  ]) {
    write({ ...base, ...overrides });
    const result = run(['--check']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
  write({ ...base, minInputLength: 1, maxInjectPerTurn: 0 });
  assert.match(ok(run(['--check'])), /OK/);
});

test('explicit config, environment, payload and process cwd in priority order', t => {
  const { dir, run, write } = fixture(t);
  const cwd = path.join(dir, 'payload root');
  const name = 'skill-routes.json';
  const args = [];
  const env = {};
  function verify(file, title) {
    write({ ...routes('a'), reminderHeader: title }, file);
    const output = JSON.parse(ok(run(args, JSON.stringify({ input: 'ui', cwd }), env)));
    assert.equal(output.reminder.split('\n')[0], title);
  }
  verify(path.join(dir, name), 'process');
  verify(path.join(dir, '.agents', name), 'process-hidden');
  verify(path.join(cwd, name), 'payload');
  verify(path.join(cwd, '.agents', name), 'payload-hidden');
  env.AGENT_SKILL_ROUTER_CONFIG = path.join(dir, 'env.json');
  verify(env.AGENT_SKILL_ROUTER_CONFIG, 'env');
  args.push('--config', path.join(dir, 'arg.json'));
  verify(args[1], 'argument');
});

for (const adapter of ['auto', 'codex', 'claude-code', 'antigravity']) {
  test(adapter + ' returns only {} on empty, malformed, blocked or unmatched stdin', t => {
    const { run, write, state } = fixture(t);
    write(routes('a'));
    const args = ['--adapter', adapter, '--state', state];
    const envelope = text => JSON.stringify({ prompt: text, lastUserInput: text });
    for (const input of ['', '{oops', 'null', '[]', '{"lastUserInput":""}', envelope('read-only audit ui'),
      envelope('先聊 ui'), envelope('build'), envelope(42)]) {
      assert.equal(ok(run(args, input)), '{}', input);
    }
    assert.equal(fs.existsSync(state), false);
    write({ routes: [{}] });
    assert.equal(ok(run(args, envelope('ui'))), '{}');
  });
}

test('stdin detects host protocols and Codex format, and examples are valid JSON', t => {
  const { run, state } = fixture(t);
  const invoke = (body, ...args) => JSON.parse(ok(run(
    ['--config', example, '--state', state, ...args], JSON.stringify(body))));
  const { reminder, matched } = invoke({ input: 'UI' }, '--adapter', 'generic');
  assert.equal(matched[0].route.id, 'review');
  const standard = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: reminder } };
  assert.deepEqual(invoke({ prompt: 'UI', session_id: 'a' }), standard);
  const codex = { prompt: 'UI', session_id: 'b', turn_id: '1' };
  assert.deepEqual(invoke(codex, '--adapter', 'auto', '--codex-format', 'system-message'), { systemMessage: reminder });
  assert.deepEqual(invoke(codex), {});
  assert.deepEqual(invoke({ event: 'UserPromptSubmit', lastUserInput: 'UI', sessionId: 'c' }, '--adapter', 'codex'), standard);
  assert.deepEqual(invoke({ lastUserInput: 'UI', conversationId: 'd' }), {
    injectSteps: [{ systemMessage: { systemMessage: reminder } }],
  });
  const hooks = path.join(root, 'examples/hooks');
  for (const name of ['claude-code.settings.json', 'codex.hooks.json']) {
    assert.match(read(path.join(hooks, name)).hooks.UserPromptSubmit[0].hooks[0].command, /--adapter/);
  }
  assert.match(read(path.join(hooks, 'antigravity.hooks.json'))['agent-skill-router'].PreInvocation[0].command, /antigravity/);
});
