import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { adapters, formatOutput } from './adapters.mjs';
import { configName } from './config.mjs';
import { loadConfig, routePrompt } from './index.mjs';

const options = {
  config: { type: 'string' },
  state: { type: 'string' },
  adapter: { type: 'string', default: 'auto' },
  'codex-format': { type: 'string', default: 'additional-context' },
  lookup: { type: 'string' },
  check: { type: 'boolean' },
  init: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

function init(file) {
  const target = path.resolve(file || configName);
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
      console.log('agent-skill-router [--config FILE] [--state FILE] [--init | --check | --lookup QUERY]\n'
        + '  [--adapter ' + adapters.join('|') + '] [--codex-format additional-context|system-message]');
      return;
    }
    if (!adapters.includes(args.adapter)) throw new Error('Unknown adapter');
    if (!['additional-context', 'system-message'].includes(args['codex-format'])) throw new Error('Unknown Codex format');
    if ([args.init, args.check, args.lookup].filter(v => v !== undefined).length > 1) {
      throw new Error('Choose one of --init, --check or --lookup');
    }
    if (args.init) return init(args.config);
    if (args.check) {
      const config = loadConfig(args.config, { check: true });
      console.log('OK: ' + config.routes.length + ' routes in ' + config.configPath);
    } else if (args.lookup !== undefined) {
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
