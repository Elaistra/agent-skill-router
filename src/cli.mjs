import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { adapters, formatOutput } from './adapters.mjs';
import { configName, findConfig } from './config.mjs';
import { loadConfig, routePrompt } from './index.mjs';
import { explainRoutes } from './matcher.mjs';

const options = {
  config: { type: 'string' },
  state: { type: 'string' },
  adapter: { type: 'string', default: 'auto' },
  'codex-format': { type: 'string', default: 'additional-context' },
  lookup: { type: 'string' },
  explain: { type: 'boolean' },
  check: { type: 'boolean' },
  init: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

function init(file) {
  const target = path.resolve(file || configName);
  if (!file) {
    const active = findConfig();
    if (active && path.relative(target, active) !== '') {
      throw new Error('A higher-priority config would hide this one: ' + active
        + '\nUse --check to inspect it or --init --config FILE to choose a target explicitly.');
    }
  }
  const source = new URL('../examples/skill-routes.example.json', import.meta.url);
  const template = fs.readFileSync(source, 'utf8');
  const root = path.dirname(target);
  const skills = JSON.parse(template).routes.map(({ skillPath }) => ({
    source: new URL(skillPath, source), dest: path.join(root, skillPath),
  }));
  for (const dest of [target, ...skills.map(skill => skill.dest)]) {
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new Error('Already exists: ' + dest);
  }
  fs.mkdirSync(root, { recursive: true });
  for (const skill of skills) {
    fs.mkdirSync(path.dirname(skill.dest), { recursive: true });
    fs.copyFileSync(skill.source, skill.dest, fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(target, template, { flag: 'wx' });
  console.log('Created ' + target);
}

function explainLookup(query, file) {
  const text = query.trim();
  if (!text) return console.log('Empty input after trimming.');
  const config = loadConfig(file);
  const decisions = explainRoutes(config, text);
  console.log('Config: ' + config.configPath);
  if (!decisions.length) return console.log('No routes configured.');
  for (const { route, reason, score, hits } of decisions) {
    if (reason === 'disabled') return console.log('Routing disabled (maxInjectPerTurn=0).');
    if (reason === 'too-short') {
      return console.log('Input too short (' + text.length + ', minInputLength=' + config.minInputLength + ').');
    }
    let outcome = 'selected';
    if (reason === 'no-match') outcome = 'no keyword or complete combo matched';
    if (reason === 'discussion') outcome = 'blocked by discussion guard';
    if (reason === 'missing') outcome = 'skillPath is not a file: ' + route.skillPath;
    if (reason === 'limit') outcome = 'over maxInjectPerTurn=' + config.maxInjectPerTurn;
    const terms = hits.length ? ', hits=' + hits.join(', ') : '';
    console.log(route.id + ' — ' + outcome + ' (score=' + score + terms + ')');
  }
}

async function readStdin() {
  process.stdin.setEncoding('utf8');
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function hook(args) {
  let result = formatOutput(args.adapter, [], '');
  try {
    const raw = (await readStdin()).replace(/^\uFEFF/, '');
    const payload = JSON.parse(raw);
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      result = routePrompt(payload, { ...args, codexFormat: args['codex-format'] });
    }
  } catch {
    // A malformed request or unavailable config must not break the host.
  }
  console.log(JSON.stringify(result));
}

export async function main(argv) {
  try {
    const { values: args } = parseArgs({ args: argv, options });
    if (args.help) {
      console.log('agent-skill-router [--config FILE] [--state FILE] [--init | --check | --lookup QUERY [--explain]]\n'
        + '  [--adapter ' + adapters.join('|') + '] [--codex-format additional-context|system-message]\n'
        + '  --lookup QUERY --explain  Show scores and reasons for skipped routes, without session state.\n'
        + '  --init  Create a starter config. Use --config FILE to choose an explicit destination.');
      return;
    }
    if (!adapters.includes(args.adapter)) throw new Error('Unknown adapter');
    if (!['additional-context', 'system-message'].includes(args['codex-format'])) throw new Error('Unknown Codex format');
    if ([args.init, args.check, args.lookup].filter(v => v !== undefined).length > 1) {
      throw new Error('Choose one of --init, --check or --lookup');
    }
    if (args.explain && args.lookup === undefined) throw new Error('--explain requires --lookup QUERY');
    if (args.init) return init(args.config);
    if (args.check) {
      const config = loadConfig(args.config, { check: true });
      console.log('OK: ' + config.routes.length + ' routes in ' + config.configPath);
    } else if (args.lookup !== undefined) {
      if (args.explain) return explainLookup(args.lookup, args.config);
      const result = routePrompt({ prompt: args.lookup }, { adapter: 'generic', config: args.config, lookup: true });
      console.log(result.reminder || 'No matching skills.');
    } else {
      await hook(args);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
