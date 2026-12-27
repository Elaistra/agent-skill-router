import { statSync } from 'node:fs';

const defaultBlocks = [
  /先聊|只聊|想聊聊|随便聊|(?:先|只|仅)讨论|只读|(?:只|仅)(?:盘点|看看|看一眼|分析|评估)|只问问|只谈思路|可行吗|现实吗/,
  /(?:别|先别|不要|先不|暂不|(?<!可)不可以|(?<!能)不能|不许)(?:先|急着|直接|马上)?(?:动|做|写|改|修改|执行|编辑|创建|生成|实现|制作|设计|新建|上手)/,
  /\b(?:(?:just|only)\s+(?:chat(?:ting)?|talk(?:ing)?|discuss(?:ing)?|plan(?:ning)?)|(?:discussion|planning)[ -]only|read[ -]?only|no (?:edits?|changes?))\b/i,
  /\b(?:don['’]?t|do not|not yet|never)\s+(?:just\s+)?(?:make|create|write|draft|edit|change|modify|touch|implement|start|execute|run|prepare|produce|generate|work on)\b/i,
  /\b(?:before\s+(?:editing|changing|modifying|implementing|writing|coding)|can\s+we\s+(?:just\s+)?(?:talk|discuss|chat)\b|is\s+(?:it|this|that)\b[^.!?\n]{0,40}\bfeasible\b)/i,
];

// Only an affirmative clause can override the guard. Keep the action near its object.
const defaultAllows = [
  /(?:^|[，,。.!！;；\n]|但|但是|不过|然后|(?<!不)可以|另外)\s*(?:请|先|只|请先)?(?:帮我|给我)?(?:在|用)?(?:副本|草稿|独立预览|测试目录)(?:上|中|里)?\s*(?:做|改|写|制作|设计|修改|实现)/,
  /(?:^|[，,。.!！;；\n]|但|但是|不过|然后|(?<!不)可以|另外)\s*(?:请|先|只|请先)?(?:帮我|给我)?(?:创建|生成|做|写|改|制作|设计|新建|修改)[^，,。.!！;；\n]{0,12}(?:副本|草稿|独立预览)/,
  /(?:但|但是|不过)\s*(?:现在)?(?:请|直接|马上|开始)(?:帮我|给我)?(?:做|改|写|修|重构|实现|执行|动手|开始)/,
  /(?:^|[,.;!\n]|\b(?:but|then|and|instead)\b)\s*(?:please\s+)?(?:just\s+)?(?:create|make|write|prepare|produce|generate|edit|modify|work on)\s+(?:[\w-]+\s+){0,4}(?:draft|copy)\b/i,
  /\b(?:but\s+now|now\s+(?:please\s+)?go\s+ahead)\b[^.!?\n]{0,20}\b(?:edit|fix|change|modify|implement|refactor|write|build|update)\b/i,
];

export function isDiscussionPrompt(text, { discussionGuard: guard } = {}) {
  if (guard === false || guard?.enabled === false) return false;
  const matches = pattern => (pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i')).test(text);
  return (guard?.blockPatterns ?? defaultBlocks).some(matches)
    && !(guard?.allowPatterns ?? defaultAllows).some(matches);
}

function keywordPattern(word) {
  const edge = '[a-zA-Z0-9_]';
  const left = /^[a-zA-Z0-9_]/.test(word) ? '(?<!' + edge + ')' : '';
  const right = /[a-zA-Z0-9_]$/.test(word) ? '(?!' + edge + ')' : '';
  const literal = word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  return new RegExp(left + literal + right, 'i');
}

export function isSkillFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function scoreRoute(route, contains) {
  const singles = (route.anyOf ?? []).filter(contains);
  const groups = (route.combo ?? []).filter(group => group.length && group.every(contains));
  return {
    route,
    score: singles.length * 10 + groups.length * 6,
    hits: [...singles, ...groups.map(group => group.join('+'))],
  };
}

export function matchRoutes(config, text, injected = new Set(), discussion = isDiscussionPrompt(text, config)) {
  return selectRoutes(config, text, injected, discussion);
}

export function explainRoutes(config, text) {
  const skipped = [];
  const selected = selectRoutes(config, text, new Set(), isDiscussionPrompt(text, config), skipped);
  return [...selected, ...skipped];
}

function selectRoutes(config, text, injected, discussion, skipped) {
  const limit = config.maxInjectPerTurn ?? 2;
  if (!limit || text.trim().length < (config.minInputLength ?? 2)) {
    skipped?.push({ reason: limit ? 'too-short' : 'disabled' });
    return [];
  }
  const cache = new Map();
  function contains(word) {
    if (!cache.has(word)) cache.set(word, keywordPattern(word).test(text));
    return cache.get(word);
  }

  const matches = [];
  for (const route of config.routes) {
    if (injected.has(route.id)) continue;
    const blocked = discussion && !route.allowInDiscussion;
    // Score blocked routes only on request, to show which rules would have matched.
    if (blocked && !skipped) continue;
    const match = scoreRoute(route, contains);
    if (!match.score) skipped?.push({ ...match, reason: 'no-match' });
    else if (blocked) skipped.push({ ...match, reason: 'discussion' });
    else if (config.requireExistingSkill !== false && !isSkillFile(route.skillPath)) {
      skipped?.push({ ...match, reason: 'missing' });
    } else matches.push(match);
  }
  matches.sort((a, b) => b.score - a.score);
  if (skipped) {
    for (const match of matches.slice(limit)) skipped.push({ ...match, reason: 'limit' });
  }
  return matches.slice(0, limit);
}
