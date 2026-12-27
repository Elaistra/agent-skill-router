# agent-skill-router

[简体中文](README.zh-CN.md) · [MIT License](LICENSE) · Node.js >= 18.18 · Zero Dependencies · Windows / macOS / Linux

**Keep your AI agent context lean by routing local `SKILL.md` files on demand — without misfiring during casual chat.**  
A tiny, offline Node.js prompt hook & CLI that matches user intent against your JSON route table, injects only the top 1–2 relevant skill paths, suppresses non-execution discussions, and deduplicates per session across **Claude Code**, **Codex CLI**, **Antigravity**, and generic CLIs.

## What Problem Does It Solve?

1. **Loading 20 skills into every prompt bloats context & degrades quality** → Sends only the 1–2 matching `SKILL.md` paths (default cap: `2` per turn), never injecting full skill bodies.
2. **Naive keyword hooks misfire constantly** → Smart ASCII word boundaries prevent `ui` from triggering on `build`, while still matching `C++`, `.md`, and Chinese phrases; a built-in bilingual **Discussion Guard** ignores prompts like *"just discussing"* or *"先别动"* so planning never wastes your first-execution reminder.
3. **Hooks nag the agent on every tool step** → Session & turn deduplication ensures each skill is suggested once per conversation and never spams repeated tool calls.

> **Scope**: Offline JSON router only. It never calls an LLM, never downloads remote skills, and never executes scripts or dynamic imports from config.

## Quick Start (30 Seconds, Zero Install)

```sh
# 1. Try a read-only lookup right away (touches nothing)
node bin/agent-skill-router.mjs --config examples/skill-routes.example.json --lookup "review UI"
node bin/agent-skill-router.mjs --config examples/skill-routes.example.json --lookup "just discussing Markdown and UI" --explain

# 2. Or initialize a minimal config + sample skills in your project
node bin/agent-skill-router.mjs --init
node bin/agent-skill-router.mjs --check

# 3. Simulate a Claude Code / Codex hook call via stdin (works in Bash & PowerShell)
echo '{"prompt":"review UI","session_id":"demo","turn_id":"1"}' | node bin/agent-skill-router.mjs
```

Expected hook output on first turn:
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"[agent-skill-router] Matched on-demand skills..."}}
```
Repeat the same execution turn or send `"just discussing Markdown"` and it returns `{}`.
The example UI review route sets `allowInDiscussion: true`, so `"just discussing UI"` still returns a review reminder without changing session state.

The `--explain` example shows why two routes with the same score have different outcomes.

```text
review — selected (score=10, hits=ui)
docs — blocked by discussion guard (score=10, hits=markdown)
```

The report identifies the active config and lists selected routes in rank order, followed by skipped routes. It shows configured keywords and complete combos, missing skill files, and the per-turn cutoff. Empty or short input and a disabled router get a single reason. The query is never echoed as a whole or saved. Both lookup modes ignore session state, so they cannot diagnose a previous turn's deduplication.

If `.agents/skill-routes.json` or `AGENT_SKILL_ROUTER_CONFIG` takes precedence over the root config, bare `--init` stops before writing. Run `--check` to inspect the active config or choose a destination with `--init --config FILE`. Existing files remain protected.

## Quick Reference for AI Agents

- **When to use**: When a workspace maintains many local `SKILL.md` files and you want deterministic, zero-token-overhead skill discovery via hooks or manual `--lookup`.
- **When NOT to use**: Semantic/embedding search across unstructured notes, or enforcing hard security permissions (`discussionGuard` is a convenience heuristic, not an access-control boundary).
- **Safe CLI behavior**:
  - Use `--lookup "<query>"` for read-only routing inspection (never reads or writes session state).
  - Use `--check` to validate JSON syntax, duplicate IDs, regexes, and skill file existence (exits non-zero on error).
  - Hook mode (stdin JSON) always fails open with `{}` and exit code `0` on empty/malformed/unmatched input so it never blocks the host agent.

| Mode / Flag | Purpose | State Side Effect |
| :--- | :--- | :--- |
| *(stdin JSON)* | Host prompt hook mode | Reads/writes session dedupe state (skipped on discussion turns or missing session ID) |
| `--lookup "<query>"` | Plain-text route lookup for CLI / agent fallback | **None (read-only)** |
| `--lookup "<query>" --explain` | Show scores and why each route was selected or skipped | **None (read-only)** |
| `--check` | Validate config schema, regexes, and `skillPath` files | **None (read-only)** |
| `--init` | Generate starter `skill-routes.json` + sample `SKILL.md` | Creates new files only (refuses overwrite) |

## Host Hook Integration

Ready-to-paste snippets live in [examples/hooks/](examples/hooks/), alongside a lean [examples/AGENTS.minimal.md](examples/AGENTS.minimal.md) template.

| `--adapter` | Host Event & Input Keys | Output on Match |
| :--- | :--- | :--- |
| `auto` *(default)* | Detects host strictly via `Object.hasOwn` (safe with empty strings) | Matches detected protocol |
| `claude-code` | `UserPromptSubmit`: `prompt`, `session_id` | `{ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }` |
| `codex` | `UserPromptSubmit`: `prompt`, `session_id`, optional `turn_id` | Same as Claude Code (`--codex-format system-message` outputs `{ systemMessage }`) |
| `antigravity` | `PreInvocation`: `lastUserInput`, `conversationId` | `{ injectSteps: [{ systemMessage: { systemMessage } }] }` |
| `generic` | `prompt ?? input ?? lastUserInput` | `{ matched: [...], reminder: "..." }` |

## Route Configuration

Config discovery order: `--config` → `AGENT_SKILL_ROUTER_CONFIG` → `<payload.cwd>/.agents/skill-routes.json` → `<payload.cwd>/skill-routes.json` → `<cwd>/...`. Relative `skillPath` entries resolve from the config file directory. See [examples/skill-routes.example.json](examples/skill-routes.example.json).

| Field | Default | Meaning |
| :--- | :--- | :--- |
| `routes` | *required* | Items with unique `id`, `skillPath`, `anyOf` (+10 pts each), `combo` (+6 pts when all words match), optional `label`, `extraNote`, `allowInDiscussion` (`false`). |
| `maxInjectPerTurn` | `2` | Max skills returned per turn (`0` disables suggestions). |
| `minInputLength` | `2` | Minimum trimmed prompt length (`>= 1`). |
| `requireExistingSkill` | `true` | Skip routes whose `skillPath` is not an existing regular file. |
| `stateTtlDays` | `7` | Days before inactive session entries are pruned. |
| `discussionGuard` | enabled | Set `false`, or override `blockPatterns` / `allowPatterns` (JS regex strings). |
| `reminderHeader` | built-in English line | Custom first line for injected reminders. |

**How Discussion Guard works**: Built-in English & Chinese patterns block non-execution prompts (*"read-only audit"*, *"don't edit yet"*, *"只读盘点"*, *"先别动"*), while allowing explicit draft/copy work (*"create a draft"*, *"在副本上改"* — and properly keeping negated sentences like *"不可以写草稿"* blocked). Read-only review skills can set `"allowInDiscussion": true`.

## State, Concurrency & JS API

- Default state lives in `os.tmpdir()/agent-skill-router/<sha1(configPath)>.state.json` (override with `--state` or `AGENT_SKILL_ROUTER_STATE`). Directory aliases of the same config share one history. When upgrading from a path that used an alias, you may see a reminder once more. Raw prompts are never saved.
- **Safe locking & recovery**: Uses atomic writes (`0o600` on POSIX), refuses symlink targets, serializes concurrent hooks via a sibling `.lock` file (~400 ms wait), and auto-recovers stale locks older than 30 s.
- **Library exports** (`src/index.mjs`): `loadConfig`, `matchRoutes`, `isDiscussionPrompt`, `formatOutput`, `routePrompt`.

```js
import { loadConfig, matchRoutes } from './src/index.mjs';

const config = loadConfig('examples/skill-routes.example.json');
console.log(matchRoutes(config, 'review UI'));
```

## Tests

```sh
npm test
# or directly:
node --test
```
