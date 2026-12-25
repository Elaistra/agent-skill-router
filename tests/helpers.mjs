import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const example = path.join(root, 'examples', 'skill-routes.example.json');
export const cli = path.join(root, 'bin', 'agent-skill-router.mjs');
export const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-router-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const state = path.join(dir, 'storage', 'session.json');
  const config = path.join(dir, 'skill-routes.json');
  const write = (data, file = config) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  function run(args = [], input = '', env = {}) {
    const childEnv = { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir };
    delete childEnv.AGENT_SKILL_ROUTER_CONFIG;
    delete childEnv.AGENT_SKILL_ROUTER_STATE;
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: dir, input, encoding: 'utf8', timeout: 10000, env: { ...childEnv, ...env },
    });
    if (result.error) throw result.error;
    return result;
  }
  return { dir, state, config, write, run };
}

export function routes(...ids) {
  return {
    requireExistingSkill: false,
    routes: ids.map(id => ({ id, skillPath: id + '/SKILL.md', anyOf: ['ui', 'design'] })),
  };
}
