# agent-skill-router

[English](README.md) · [MIT 许可](LICENSE) · Node.js >= 18.18 · 零第三方依赖 · Windows / macOS / Linux

**别把几十个 `SKILL.md` 一股脑塞进系统提示词——用 0 依赖的按需路由器，只在真用得上时提醒 1～2 个本地技能，闲聊讨论绝不误触。**  
纯 Node.js 离线运行，支持 **Claude Code**、**Codex CLI**、**Antigravity** 和通用 CLI，自带中英双语讨论态防误触、单轮上限和会话去重。

## 它能解决什么痛点？

1. **装了一堆 Skill，上下文直接爆炸、模型注意力被稀释** → 平时零占位，只在命中本轮任务时注入匹配的路径和简短提示（默认每轮最多 `2` 条），绝不硬塞整篇技能正文。
2. **普通关键词钩子天天乱触发** → 智能 ASCII 词边界让 `ui` 不会误伤 `build`，同时照常命中 `C++`、`.md` 和中文词组；内置中英双语**讨论态守卫（Discussion Guard）**，遇到“先聊聊 / 只读盘点 / 先别动 / just discussing”自动静默，不白白消耗首次执行提醒。
3. **同一个技能每步工具调用都在刷屏** → 按会话 ID 和 `turn_id` 去重，同一会话同一技能只提醒一次，多步工具调用不重复轰炸。

> **能力边界**：纯离线本地 JSON 路由器。不调大模型 API、不联网下技能、也绝不动态执行配置里的任何外部脚本。

## 30 秒快速上手（免安装）

```sh
# 1. 零改动试跑只读查询（不生成任何文件）
node bin/agent-skill-router.mjs --config examples/skill-routes.example.json --lookup "只读盘点界面"
node bin/agent-skill-router.mjs --config examples/skill-routes.example.json --lookup "只讨论文档和 UI" --explain

# 2. 或在项目根目录一键初始化最小配置与示例技能
node bin/agent-skill-router.mjs --init
node bin/agent-skill-router.mjs --check

# 3. 用管道模拟 Claude Code / Codex 钩子调用（Bash 和 PowerShell 均适用）
echo '{"prompt":"review UI","session_id":"demo","turn_id":"1"}' | node bin/agent-skill-router.mjs
```

首次触发输出：
```json
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"[agent-skill-router] Matched on-demand skills..."}}
```
重复提交同一执行轮，或发送 `"先别动，只聊聊文档"` 时，静默返回 `{}`。
示例中的 UI 审查路由设有 `allowInDiscussion: true`，所以 `"先别动，只聊聊 UI"` 仍会触发审查提醒，且不会改动会话状态。

加上 `--explain`，就能看出为什么两条路由同得 10 分，只有 UI 审查入选。

```text
review — selected (score=10, hits=ui)
docs — blocked by discussion guard (score=10, hits=文档)
```

诊断先显示实际使用的配置文件，再按排名列出已选路由和跳过原因。它会列出命中的配置关键词、组合词、缺失的技能文件或名额限制。输入为空、过短或提醒已关闭时，直接提示原因。工具不会回显或保存整段查询。两种查询模式都不读写会话状态，因此无法判断某轮提醒是否已被会话去重。

当 `.agents/skill-routes.json` 或 `AGENT_SKILL_ROUTER_CONFIG` 指向优先级更高的配置时，直接运行 `--init` 会在写入前停下。用 `--check` 检查生效的配置，或用 `--init --config FILE` 明确指定新文件，已有文件仍受保护。

## 给 AI Agent 的快速速查

- **什么时候用**：本地仓库维护了多个 `SKILL.md`，需要通过 Hook 自动按需提示、或让 Agent 在缺少线索时用 `--lookup` 自行检索匹配技能路径。
- **什么时候别用**：对无结构笔记做向量语义搜索；或当作安全权限拦截器（`discussionGuard` 只是防误触启发式规则，不替代权限控制）。
- **稳定行为契约**：
  - `--lookup "<短语>"` 纯只读查询，**绝不读写会话状态**。
  - `--check` 校验 JSON 语法、重复 ID、正则合法性与 `skillPath` 是否为真实文件，出错返回非 `0` 退出码。
  - Hook 模式（读 stdin JSON）遇空输入、畸形 JSON、被拦截或无命中时一律返回 `{}` 且退出码 `0`，绝不卡死宿主。

| 模式 / 参数 | 作用 | 状态副作用 |
| :--- | :--- | :--- |
| *(stdin JSON)* | 宿主提示词 Hook 模式 | 读写会话去重状态（讨论轮或无 session ID 时跳过） |
| `--lookup "<短语>"` | 命令行/Agent 纯文本查路由 | **无（纯只读）** |
| `--lookup "<短语>" --explain` | 显示路由得分及入选或跳过的原因 | **无（纯只读）** |
| `--check` | 校验路由表配置、正则与文件存在性 | **无（纯只读）** |
| `--init` | 生成最小 `skill-routes.json` 与示例 `SKILL.md` | 仅新建文件，绝不覆盖已有文件 |

## 接入主流 Agent 宿主

即拷即用的配置片段在 [examples/hooks/](examples/hooks/)，同时附赠一份搭配使用的精简 [examples/AGENTS.minimal.md](examples/AGENTS.minimal.md) 示范。

| `--adapter` | 宿主事件与输入字段 | 命中输出格式 |
| :--- | :--- | :--- |
| `auto` *(默认)* | 严格按 `Object.hasOwn` 键存在性自动识别（空字符串不误判） | 跟随对应宿主协议 |
| `claude-code` | `UserPromptSubmit`：`prompt`、`session_id` | `{ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }` |
| `codex` | `UserPromptSubmit`：`prompt`、`session_id`、可选 `turn_id` | 默认同 Claude Code（传 `--codex-format system-message` 输出 `{ systemMessage }`） |
| `antigravity` | `PreInvocation`：`lastUserInput`、`conversationId` | `{ injectSteps: [{ systemMessage: { systemMessage } }] }` |
| `generic` | `prompt ?? input ?? lastUserInput` | `{ matched: [...], reminder: "..." }` |

## 路由表配置

配置发现顺序：`--config` → `AGENT_SKILL_ROUTER_CONFIG` → `<payload.cwd>/.agents/skill-routes.json` → `<payload.cwd>/skill-routes.json` → 当前目录。相对路径 `skillPath` 基于配置文件所在目录解析。完整示范见 [examples/skill-routes.example.json](examples/skill-routes.example.json)。

| 字段 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `routes` | *必填* | 路由数组：含唯一 `id`、`skillPath`、`anyOf`（命中计 10 分）、`combo`（组内全中计 6 分），可选 `label`、`extraNote`、`allowInDiscussion`（默认 `false`）。 |
| `maxInjectPerTurn` | `2` | 每轮最多提醒条数，设为 `0` 关闭提醒。 |
| `minInputLength` | `2` | 触发所需的最小有效输入长度（整数 `>= 1`）。 |
| `requireExistingSkill` | `true` | 自动过滤不存在或非普通文件的 `skillPath`。 |
| `stateTtlDays` | `7` | 不活跃会话状态的过期清理天数。 |
| `discussionGuard` | 开启 | 设为 `false` 关闭，或自定义 `blockPatterns` / `allowPatterns`（JS 正则字符串）。 |
| `reminderHeader` | 内置英文首行 | 自定义注入提醒的第一行标题。 |

**讨论态守卫说明**：内置中英文规则会拦截“先聊 / 只读盘点 / 先别动 / read-only audit / don't edit yet”等非执行轮次；明确要求“在副本上改 / 写份草稿 / create a draft”时自动放行（同时正确拦截“只讨论，不可以写草稿”这类否定句）。只读审查类技能可单独加 `"allowInDiscussion": true` 豁免。

## 状态存储、并发与 JS API

- 状态默认写入 `os.tmpdir()/agent-skill-router/<sha1(configPath)>.state.json`（可用 `--state` 或 `AGENT_SKILL_ROUTER_STATE` 指定），不保存用户原始提示词。同一配置经不同目录别名打开时共用去重记录。如果升级前用过目录别名，升级后可能再提醒一次。
- **原子写入与死锁自愈**：原子重命名（POSIX `0o600`），拒绝写入符号链接；并发调用用 `.lock` 锁串行保护（约 400 ms 等待窗），超过 30 秒的陈旧遗留锁自动清理恢复。
- **公共编程接口**（`src/index.mjs`）：`loadConfig`、`matchRoutes`、`isDiscussionPrompt`、`formatOutput`、`routePrompt`。

```js
import { loadConfig, matchRoutes } from './src/index.mjs';

const config = loadConfig('examples/skill-routes.example.json');
console.log(matchRoutes(config, '只读盘点界面'));
```

## 运行离线测试

```sh
npm test
# 或直接执行：
node --test
```
