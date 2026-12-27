import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig, matchRoutes, isDiscussionPrompt } from '../src/index.mjs';
import { example, fixture, routes } from './helpers.mjs';

test('ASCII boundaries are applied independently to literal terms', () => {
  const config = routes('test');
  config.routes[0].anyOf = ['ui', 'v2', '_id', '.md', 'C++', 'C#', '高保真原型', '[x]', 'a.b'];
  for (const miss of ['build', 'ui2', 'x_ui', 'ui_foo', 'v22', 'a_id', '_idx', '.mdx', 'XC++', 'axb']) {
    assert.deepEqual(matchRoutes(config, miss), [], miss);
  }
  const [match] = matchRoutes(config, '做UI界面 V2 _id test.md C++17 c#版 设计高保真原型稿 a[x]b A.B');
  assert.deepEqual(match.hits, config.routes[0].anyOf);
  assert.equal(match.score, 90);
});

test('each term and complete combo scores once, ties stay in config order', () => {
  const config = routes('z', 'a', 'later');
  config.routes[2].combo = [['ui', 'design'], ['missing', 'ui'], ['design', 'app']];
  const query = 'ui design app UI';
  const pick = () => matchRoutes(config, query).map(m => [m.route.id, m.score]);
  assert.deepEqual(pick(), [['later', 32], ['z', 20]]);
  config.maxInjectPerTurn = 3;
  assert.deepEqual(pick(), [['later', 32], ['z', 20], ['a', 20]]);
  config.maxInjectPerTurn = 0;
  assert.deepEqual(pick(), []);
});

test('minInputLength defaults to two and accepts one', () => {
  const config = routes('ink');
  config.routes[0].anyOf = ['画'];
  assert.equal(matchRoutes(config, ' 画 ').length, 0);
  assert.equal(matchRoutes({ ...config, minInputLength: 1 }, '画').length, 1);
});

test('skill paths resolve from config, missing files and directories are filtered', t => {
  const { write, config, dir } = fixture(t);
  assert.equal(loadConfig(example).routes[0].skillPath, path.join(path.dirname(example), 'skills/docs/SKILL.md'));
  const data = routes('a', 'b', 'c');
  data.routes[0].skillPath = '.';
  data.routes[1].skillPath = path.basename(config);
  delete data.requireExistingSkill;
  write(data);
  const loaded = loadConfig(config);
  assert.equal(loaded.routes[0].skillPath, dir);
  assert.deepEqual(matchRoutes(loaded, 'UI').map(m => m.route.id), ['b']);
  assert.equal(matchRoutes({ ...loaded, requireExistingSkill: false }, 'UI').length, 2);
});

test('discussion stays blocked, including negated draft requests', () => {
  for (const text of ['先聊聊界面', '只读盘点', '先别动', '只讨论，先不要写草稿', '只谈思路',
    'JUST DISCUSSING', 'read-only audit', "don't edit yet", 'don’t edit yet', 'do not create a draft']) {
    assert.equal(isDiscussionPrompt(text), true, text);
  }
});

test('explicit requests on copies and drafts override discussion rules', () => {
  for (const text of ['先别动原件，在副本上改 UI', '先聊，帮我写一份草稿', '先不动原文件，做个副本',
    "Don't edit yet, but create a draft", 'Read-only audit, then make a copy', 'write a draft, do not edit the original']) {
    assert.equal(isDiscussionPrompt(text), false, text);
  }
});

test('guard switches, custom regex lists and per-route exemptions', () => {
  const config = routes('write', 'review');
  config.routes[1].allowInDiscussion = true;
  assert.deepEqual(matchRoutes(config, '先聊 UI').map(m => m.route.id), ['review']);
  config.discussionGuard = { enabled: false };
  assert.equal(matchRoutes(config, '先聊 UI').length, 2);
  config.discussionGuard = { blockPatterns: ['^pause'], allowPatterns: ['resume$'] };
  assert.equal(matchRoutes(config, 'PAUSE UI').length, 1);
  assert.equal(matchRoutes(config, 'pause UI resume').length, 2);
  assert.equal(matchRoutes(config, '先聊 UI').length, 2);
});

test('negation inside draft clauses cannot trigger an affirmative override', () => {
  for (const text of ['先聊文档，不要先写草稿', '只讨论，不可以写草稿', '先别动，不可以改副本',
    '不能改文档', '不许写草稿', '不可以写文档草稿',
    '别急着改代码，先看看 ui', 'is this ui redesign feasible?', 'can we talk about ui first before editing?',
    'do not generate a draft markdown', 'only discuss markdown, do not just write a draft']) {
    assert.equal(isDiscussionPrompt(text), true, text);
  }
  for (const text of ['先别动文档，给我写份草稿', '先讨论，可以写草稿', '虽然刚才说先别动，但现在直接帮我改 ui 吧',
    '能不能改文档', '可不可以写文档草稿',
    'just discussing markdown, create a markdown draft', 'don\'t edit yet, but now go ahead and fix ui']) {
    assert.equal(isDiscussionPrompt(text), false, text);
  }
});
