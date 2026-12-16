'use strict';
// robots.txt parser following RFC 9309: groups by user-agent, most specific
// (longest) matching rule wins, Allow wins ties, supports * and $ wildcards.

const CRAWLERS = [
  // Search engines
  { token: 'Googlebot', owner: 'Google', kind: 'search', purpose: 'Google Search indexing' },
  { token: 'Bingbot', owner: 'Microsoft', kind: 'search', purpose: 'Bing Search (also grounds Copilot answers)' },
  // AI search / answer engines (these drive citations in AI answers)
  { token: 'OAI-SearchBot', owner: 'OpenAI', kind: 'ai-search', purpose: 'ChatGPT search results and citations' },
  { token: 'ChatGPT-User', owner: 'OpenAI', kind: 'ai-user', purpose: 'Fetches pages when a ChatGPT user asks' },
  { token: 'Claude-SearchBot', owner: 'Anthropic', kind: 'ai-search', purpose: 'Claude search results quality' },
  { token: 'Claude-User', owner: 'Anthropic', kind: 'ai-user', purpose: 'Fetches pages when a Claude user asks' },
  { token: 'PerplexityBot', owner: 'Perplexity', kind: 'ai-search', purpose: 'Perplexity answer citations' },
  { token: 'Perplexity-User', owner: 'Perplexity', kind: 'ai-user', purpose: 'Fetches pages when a Perplexity user asks' },
  // AI training crawlers
  { token: 'GPTBot', owner: 'OpenAI', kind: 'ai-training', purpose: 'Training OpenAI models' },
  { token: 'ClaudeBot', owner: 'Anthropic', kind: 'ai-training', purpose: 'Training Anthropic models' },
  { token: 'Google-Extended', owner: 'Google', kind: 'ai-training', purpose: 'Gemini training & grounding opt-out token' },
  { token: 'Applebot-Extended', owner: 'Apple', kind: 'ai-training', purpose: 'Apple Intelligence training opt-out token' },
  { token: 'CCBot', owner: 'Common Crawl', kind: 'ai-training', purpose: 'Open dataset used by many LLMs' },
  { token: 'Meta-ExternalAgent', owner: 'Meta', kind: 'ai-training', purpose: 'Training Meta AI models' },
  { token: 'Bytespider', owner: 'ByteDance', kind: 'ai-training', purpose: 'Training ByteDance models' },
];

function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ type: key, path: value });
      lastWasAgent = false;
    } else if (key === 'sitemap') {
      sitemaps.push(value);
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return { groups, sitemaps };
}

function ruleMatches(rulePath, path) {
  if (rulePath === '') return false;
  const escaped = rulePath.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const anchored = escaped.endsWith('$') ? escaped : escaped + '.*';
  try { return new RegExp('^' + anchored).test(path); } catch { return false; }
}

/** Find the group applying to a UA token (exact product match, else '*'). */
function groupsFor(parsed, token) {
  const t = token.toLowerCase();
  const specific = parsed.groups.filter((g) => g.agents.some((a) => a === t));
  if (specific.length) return { groups: specific, matchedBy: token };
  const star = parsed.groups.filter((g) => g.agents.includes('*'));
  return { groups: star, matchedBy: star.length ? '*' : null };
}

function isAllowed(parsed, token, path) {
  const { groups, matchedBy } = groupsFor(parsed, token);
  const rules = groups.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue;
    const len = r.path.replace(/\*/g, '').length;
    if (!best || len > best.len || (len === best.len && r.type === 'allow')) best = { ...r, len };
  }
  return {
    allowed: !best || best.type === 'allow',
    rule: best ? `${best.type === 'allow' ? 'Allow' : 'Disallow'}: ${best.path}` : null,
    matchedBy,
  };
}

function evaluateCrawlers(robotsText, path, robotsFound) {
  const parsed = parseRobots(robotsText);
  return {
    parsed,
    crawlers: CRAWLERS.map((c) => {
      if (!robotsFound) return { ...c, allowed: true, rule: null, matchedBy: null, note: 'No robots.txt, so all crawlers are allowed by default' };
      return { ...c, ...isAllowed(parsed, c.token, path) };
    }),
  };
}

module.exports = { parseRobots, isAllowed, evaluateCrawlers, CRAWLERS };
