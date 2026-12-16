'use strict';
// Orchestrates fetching, extraction and every SEO / AEO check, then builds
// a Minto-style summary (answer -> supporting points -> evidence).

const { fetchPage, normaliseUrl } = require('./fetcher');
const { extract, words } = require('./extract');
const { evaluateCrawlers } = require('./robots');
const render = require('./render');
const S = require('./sources');

const BOT_UAS = {
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)',
  'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot',
  ClaudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  PerplexityBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
};

const IMPACT_WEIGHT = { high: 3, medium: 2, low: 1 };
const STATUS_SCORE = { pass: 1, warn: 0.5, hidden: 0.25, fail: 0 };

function check(area, category, id, title, status, found, why, fix, impact, source) {
  return { area, category, id, title, status, found, why, fix: status === 'pass' ? null : fix, impact, source };
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const trunc = (s, n = 90) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s);

async function analyse(input, { renderJs = true } = {}) {
  const url = normaliseUrl(input);
  const page = await fetchPage(url);
  if (!page.body && !page.ok) {
    const err = new Error(page.error || `The server answered with HTTP ${page.status}.`);
    err.status = 422;
    throw err;
  }
  const finalUrl = new URL(page.finalUrl);
  const origin = finalUrl.origin;

  const [robotsRes, llmsRes, renderRes, botResults] = await Promise.all([
    fetchPage(origin + '/robots.txt', { timeoutMs: 10000 }),
    fetchPage(origin + '/llms.txt', { timeoutMs: 10000 }),
    renderJs ? render.renderPage(finalUrl.href) : Promise.resolve({ available: render.available(), skipped: true }),
    Promise.all(Object.entries(BOT_UAS).map(async ([name, ua]) => {
      const r = await fetchPage(finalUrl, { userAgent: ua, timeoutMs: 12000 });
      return { name, status: r.status, words: r.body ? words(extract(r.body, r.finalUrl).bodyText) : 0, error: r.error || null };
    })),
  ]);

  const raw = extract(page.body, finalUrl.href);
  const rendered = renderRes.html ? extract(renderRes.html, finalUrl.href) : null;

  const robotsFound = robotsRes.ok && !/<html/i.test(robotsRes.body.slice(0, 500));
  const robots = evaluateCrawlers(robotsFound ? robotsRes.body : '', finalUrl.pathname + finalUrl.search, robotsFound);
  const llmsFound = llmsRes.ok && !/<html|<!doctype/i.test(llmsRes.body.slice(0, 500)) && llmsRes.body.trim().length > 20;

  // Sitemap: declared in robots.txt, else /sitemap.xml
  const sitemapUrl = robots.parsed.sitemaps[0] || origin + '/sitemap.xml';
  const sitemapRes = await fetchPage(sitemapUrl, { timeoutMs: 10000 });
  const sitemapOk = sitemapRes.ok && /<(urlset|sitemapindex)/i.test(sitemapRes.body.slice(0, 5000));
  const inSitemap = sitemapOk && sitemapRes.body.includes(finalUrl.href.replace(/&/g, '&amp;'));

  const checks = [];
  const add = (...a) => checks.push(check(...a));
  const ctx = { page, raw, rendered, renderRes, robots, robotsFound, finalUrl };

  /* ---------------- SEARCH ENGINES: crawl & index ---------------- */
  const statusOk = page.status >= 200 && page.status < 300;
  add('seo', 'Crawl & index', 'http-status', 'Page responds with HTTP 200', statusOk ? 'pass' : 'fail',
    `HTTP ${page.status}${page.chain.length ? ` after ${page.chain.length} redirect(s)` : ''}`,
    'Only pages that return a 2xx status can be indexed.',
    'Make the URL return 200, or link to the final URL directly.', 'high', S.httpStatus);

  if (page.chain.length) {
    const permanent = page.chain.every((c) => c.status === 301 || c.status === 308);
    add('seo', 'Crawl & index', 'redirects', 'Redirect chain is short and permanent',
      page.chain.length > 1 ? 'warn' : permanent ? 'pass' : 'warn',
      page.chain.map((c) => `${c.status} ${trunc(c.url, 60)}`).join(' → ') + ` → ${trunc(page.finalUrl, 60)}`,
      'Each hop wastes crawl budget and slows users; temporary (302/307) redirects send weaker signals about the final URL.',
      'Link to the final URL directly and use a single 301/308 redirect.', 'medium', S.redirects);
  }

  add('seo', 'Crawl & index', 'https', 'Served over HTTPS', finalUrl.protocol === 'https:' ? 'pass' : 'fail',
    finalUrl.protocol === 'https:' ? 'Secure connection' : 'Page is served over plain HTTP',
    'HTTPS is part of Google’s page-experience signals and browsers flag HTTP pages as “Not secure”.',
    'Install a TLS certificate and 301-redirect HTTP to HTTPS.', 'high', S.https);

  const xRobots = page.headers['x-robots-tag'] || '';
  const noindex = /noindex|none/i.test(raw.robotsMeta || '') || /noindex|none/i.test(xRobots);
  add('seo', 'Crawl & index', 'indexable', 'Page is allowed to be indexed', noindex ? 'fail' : 'pass',
    noindex ? `noindex found in ${raw.robotsMeta ? `meta robots (“${raw.robotsMeta}”)` : `X-Robots-Tag header (“${xRobots}”)`}` : (raw.robotsMeta ? `meta robots: “${raw.robotsMeta}”` : 'No noindex directive'),
    'A noindex directive removes the page from search results and from AI features built on the search index.',
    'Remove noindex from the meta robots tag / X-Robots-Tag header if the page should rank.', 'high', S.noindex);

  const gbot = robots.crawlers.find((c) => c.token === 'Googlebot');
  const bbot = robots.crawlers.find((c) => c.token === 'Bingbot');
  add('seo', 'Crawl & index', 'robots-search', 'robots.txt allows search engine crawlers',
    !robotsFound ? 'warn' : gbot.allowed && bbot.allowed ? 'pass' : 'fail',
    !robotsFound ? `No robots.txt at ${origin}/robots.txt (everything is crawlable by default)` :
      `Googlebot: ${gbot.allowed ? 'allowed' : 'blocked by ' + gbot.rule}; Bingbot: ${bbot.allowed ? 'allowed' : 'blocked by ' + bbot.rule}`,
    'Blocked URLs cannot be crawled, so their content cannot rank. Bing’s index also grounds Copilot and other AI answers.',
    robotsFound ? 'Remove the Disallow rule that matches this path for Googlebot / Bingbot.' : 'Add a robots.txt that allows crawling and declares your sitemap.',
    robotsFound ? 'high' : 'low', S.robots);

  add('seo', 'Crawl & index', 'sitemap', 'XML sitemap is available', sitemapOk ? (inSitemap ? 'pass' : 'warn') : 'warn',
    sitemapOk ? `${trunc(sitemapUrl, 70)}${inSitemap ? ' lists this URL' : ' found, but this exact URL was not seen in it (it may be in a child sitemap)'}` : `No valid sitemap at ${trunc(sitemapUrl, 70)}`,
    'Sitemaps help search engines discover and re-crawl important URLs.',
    'Publish an XML sitemap containing this URL and reference it with a Sitemap: line in robots.txt.', 'medium', S.sitemap);

  const canon = raw.canonical;
  const canonSelf = canon && stripHash(canon) === stripHash(finalUrl.href);
  add('seo', 'Crawl & index', 'canonical', 'Canonical URL is set',
    !canon ? 'warn' : raw.canonicalCount > 1 ? 'fail' : canonSelf ? 'pass' : 'warn',
    !canon ? 'No rel="canonical" tag' : raw.canonicalCount > 1 ? `${raw.canonicalCount} canonical tags (conflicting)` :
      canonSelf ? `Self-referencing: ${trunc(canon, 70)}` : `Points elsewhere: ${trunc(canon, 70)}`,
    'The canonical tells search engines which URL to index when duplicates exist (tracking parameters, http/https, trailing slashes).',
    !canon ? 'Add <link rel="canonical" href="(this page’s preferred URL)">.' : 'Use exactly one canonical tag. If it points to another URL, confirm that is intended; this page will not be indexed itself.',
    'medium', S.canonical);

  /* ---------------- SEARCH ENGINES: on-page ---------------- */
  const tLen = raw.title ? raw.title.length : 0;
  add('seo', 'Search snippet', 'title', 'Title tag is present and well sized',
    !raw.title ? 'fail' : tLen < 20 || tLen > 65 ? 'warn' : 'pass',
    raw.title ? `“${trunc(raw.title, 80)}” (${tLen} characters)` : 'No <title> tag',
    'The title is the main clickable headline in search results and a strong relevance signal. Long titles get truncated (roughly 600px ≈ 50–60 characters).',
    !raw.title ? 'Add a unique, descriptive <title> with the main topic first.' : tLen < 20 ? 'Expand the title to describe the page clearly (aim for 30–60 characters).' : 'Shorten the title to about 60 characters and put the key topic first.',
    'high', S.title);

  const dLen = raw.description ? raw.description.length : 0;
  add('seo', 'Search snippet', 'description', 'Meta description is present and well sized',
    !raw.description ? 'warn' : dLen < 70 || dLen > 160 ? 'warn' : 'pass',
    raw.description ? `“${trunc(raw.description, 120)}” (${dLen} characters)` : 'No meta description',
    'Search engines often show the meta description as the snippet; a clear one improves click-through. AI tools also use it as a page summary.',
    !raw.description ? 'Write a 120–160 character summary that answers “what will I get on this page?”.' : dLen < 70 ? 'Expand it to 120–160 characters.' : 'Trim it to about 155 characters so it is not cut off.',
    'medium', S.description);

  const h1s = raw.headings.filter((h) => h.level === 1);
  add('seo', 'Content structure', 'h1', 'One clear H1 heading',
    h1s.length === 1 && h1s[0].text ? 'pass' : h1s.length === 0 ? 'fail' : 'warn',
    h1s.length ? h1s.map((h) => `“${trunc(h.text || '(empty)', 70)}”`).join(', ') : 'No <h1> on the page',
    'The H1 tells people and machines what the page is about.',
    h1s.length === 0 ? 'Add one <h1> that states the page topic.' : 'Keep a single H1 and turn the others into H2s.', 'high', S.headings);

  let skips = 0, firstSkip = '';
  raw.headings.reduce((prev, h) => {
    if (prev && h.level > prev + 1) { skips++; firstSkip = firstSkip || `H${prev} → H${h.level} at “${trunc(h.text, 40)}”`; }
    return h.level;
  }, 0);
  add('seo', 'Content structure', 'heading-order', 'Heading levels are in logical order',
    raw.headings.length < 2 ? 'warn' : skips ? 'warn' : 'pass',
    raw.headings.length < 2 ? `Only ${raw.headings.length} heading(s) on the page` : skips ? `${skips} skipped level(s), e.g. ${firstSkip}` : `${raw.headings.length} headings, no skipped levels`,
    'A clean H1 → H2 → H3 outline helps crawlers and LLMs split the page into topics and passages.',
    'Use headings to outline sections without skipping levels.', 'medium', S.headings);

  const totalWords = (rendered || raw).mainWordCount;
  add('seo', 'Content structure', 'content-depth', 'Enough main content to be useful',
    totalWords >= 300 ? 'pass' : totalWords >= 120 ? 'warn' : 'fail',
    `${totalWords.toLocaleString()} words in the main content area (<${raw.mainSel}>)`,
    'Pages with very little text rarely answer a query fully. There is no magic word count; this flags pages that may be thin.',
    'Add substantive, original content that fully answers the visitor’s question.', 'medium', S.helpful);

  const imgs = raw.images.filter((i) => i.src && !/^data:/.test(i.src));
  const noAlt = imgs.filter((i) => !i.hasAlt);
  add('seo', 'Media', 'img-alt', 'Images have alt text',
    !imgs.length ? 'pass' : noAlt.length === 0 ? 'pass' : pct(noAlt.length, imgs.length) > 30 ? 'fail' : 'warn',
    !imgs.length ? 'No images in the HTML' : `${imgs.length - noAlt.length}/${imgs.length} images have an alt attribute`,
    'Alt text is how search engines and LLMs understand an image; without it the image is invisible to them.',
    'Add descriptive alt text to meaningful images and alt="" to decorative ones.', 'medium', S.imageAlt);

  const vague = raw.links.filter((l) => /^(click here|here|read more|more|learn more|this|link|go)$/i.test(l.text));
  const emptyLinks = raw.links.filter((l) => !l.text);
  const internal = raw.links.filter((l) => l.internal).length;
  add('seo', 'Links', 'anchor-text', 'Links use descriptive anchor text',
    vague.length + emptyLinks.length === 0 ? 'pass' : vague.length + emptyLinks.length > 5 ? 'fail' : 'warn',
    `${raw.links.length} links (${internal} internal, ${raw.links.length - internal} external)` +
      (vague.length ? `; ${vague.length} vague (e.g. “${vague[0].text}”)` : '') + (emptyLinks.length ? `; ${emptyLinks.length} with no text` : ''),
    'Anchor text tells crawlers what the linked page is about. Empty or generic anchors waste that signal.',
    'Rewrite links so the text describes the destination, and give icon-only links an aria-label.', 'low', S.links);

  add('seo', 'Links', 'internal-links', 'Page links to other pages on the site',
    internal >= 3 ? 'pass' : internal >= 1 ? 'warn' : 'fail', `${internal} internal links found in the HTML`,
    'Internal links let crawlers discover pages and pass context between them.',
    'Add contextual links to related pages on your site.', 'low', S.links);

  add('seo', 'Mobile & technical', 'viewport', 'Mobile viewport is configured', raw.viewport ? 'pass' : 'fail',
    raw.viewport ? `viewport: ${raw.viewport}` : 'No <meta name="viewport">',
    'Google indexes the mobile version of pages; without a viewport tag the page renders as a zoomed-out desktop page on phones.',
    'Add <meta name="viewport" content="width=device-width, initial-scale=1">.', 'high', S.mobile);

  add('seo', 'Mobile & technical', 'lang', 'Language is declared', raw.lang ? 'pass' : 'warn',
    raw.lang ? `<html lang="${raw.lang}">` : 'No lang attribute on <html>',
    'The language attribute helps search engines, translators and assistive tech handle the content correctly.',
    'Add lang (e.g. lang="en-AU") to the <html> element.', 'low', S.lang);

  const headerCharset = (/charset=([^;]+)/i.exec(page.headers['content-type'] || '') || [])[1];
  const charset = raw.charset || headerCharset;
  add('seo', 'Mobile & technical', 'charset', 'Character encoding is declared', charset ? (/utf-?8/i.test(charset) ? 'pass' : 'warn') : 'fail',
    charset ? `${raw.charset ? '<meta charset>' : 'Content-Type header'}: ${charset}` : 'No charset in a <meta> tag or the Content-Type header',
    'Without a declared encoding, browsers and crawlers may guess wrong and garble characters such as ©, é or curly quotes.',
    'Add <meta charset="utf-8"> as the first element in <head> and send charset=utf-8 in the Content-Type header.', 'low', S.charset);

  const ttfb = page.ttfbMs || page.timeMs;
  add('seo', 'Mobile & technical', 'speed', 'Server responds quickly',
    ttfb <= 800 ? 'pass' : ttfb <= 1800 ? 'warn' : 'fail',
    `First response in ${(ttfb / 1000).toFixed(2)}s; HTML ${(raw.htmlBytes / 1024).toFixed(0)} KB${page.headers['content-encoding'] ? ` (${page.headers['content-encoding']})` : ' (not compressed)'}`,
    'Slow server responses delay everything else and can reduce crawl rate. web.dev rates TTFB ≤0.8s as good. (Measured from this server, so treat as indicative.)',
    'Use caching / a CDN and reduce server processing time.', 'medium', S.ttfb);

  add('seo', 'Mobile & technical', 'favicon', 'Favicon is declared', raw.favicon ? 'pass' : 'warn',
    raw.favicon ? trunc(raw.favicon, 80) : 'No <link rel="icon">', 'Search results show the site favicon next to your listing.',
    'Add <link rel="icon" href="/favicon.ico"> (at least 48×48px).', 'low', S.favicon);

  const sd = raw.jsonld;
  const microTypes = raw.microdata.map((t) => String(t).split(/[/#]/).pop()).filter(Boolean);
  sd.types = [...new Set([...sd.types, ...microTypes])];
  const sdErrors = sd.blocks.filter((b) => !b.ok);
  add('seo', 'Structured data', 'schema', 'Structured data (schema.org) is present and valid',
    sdErrors.length ? 'fail' : sd.types.length ? 'pass' : raw.microdata.length ? 'pass' : 'warn',
    sdErrors.length ? `${sdErrors.length} JSON-LD block(s) fail to parse: ${sdErrors[0].error}` :
      sd.types.length ? `Types: ${sd.types.slice(0, 8).join(', ')}${raw.microdata.length ? ' (incl. microdata)' : ''}` : 'No structured data found',
    'Structured data makes the page eligible for rich results and gives machines unambiguous facts (organisation, product, article, price).',
    sdErrors.length ? 'Fix the JSON syntax in the broken <script type="application/ld+json"> block.' : 'Add JSON-LD for the page type (Organization, Article, Product, LocalBusiness, BreadcrumbList…).',
    'medium', S.structuredData);

  const hasOg = raw.og['og:title'] && raw.og['og:description'] && raw.og['og:image'];
  add('seo', 'Search snippet', 'social', 'Social sharing tags (Open Graph) are complete',
    hasOg ? 'pass' : Object.keys(raw.og).length ? 'warn' : 'warn',
    ['og:title', 'og:description', 'og:image'].map((k) => `${k} ${raw.og[k] ? '✓' : '✗'}`).join('; ') + (raw.twitter['twitter:card'] ? `; twitter:card ${raw.twitter['twitter:card']}` : ''),
    'Open Graph tags control the title, description and image when the page is shared or previewed in chat apps.',
    'Add og:title, og:description, og:image (1200×630) and twitter:card.', 'low', S.og);

  if (raw.hreflang.length) {
    add('seo', 'Mobile & technical', 'hreflang', 'Language alternates (hreflang)', 'pass',
      raw.hreflang.slice(0, 6).map((h) => h.lang).join(', '), 'hreflang points each audience to the right language/region version.', null, 'low', S.hreflang);
  }

  /* ---------------- LLMs / AEO: access ---------------- */
  const aiBots = robots.crawlers.filter((c) => c.kind !== 'search');
  const searchAi = aiBots.filter((c) => c.kind === 'ai-search' || c.kind === 'ai-user');
  const blockedSearchAi = searchAi.filter((c) => !c.allowed);
  const blockedTraining = aiBots.filter((c) => c.kind === 'ai-training' && !c.allowed);
  add('aeo', 'AI access', 'ai-robots', 'AI answer engines may crawl this page',
    blockedSearchAi.length === 0 ? 'pass' : blockedSearchAi.length >= searchAi.length / 2 ? 'fail' : 'warn',
    (blockedSearchAi.length ? `Blocked: ${blockedSearchAi.map((c) => c.token).join(', ')}` : `All ${searchAi.length} AI search/user agents allowed`) +
      (blockedTraining.length ? `; training crawlers blocked: ${blockedTraining.map((c) => c.token).join(', ')}` : ''),
    'AI search bots (OAI-SearchBot, Claude-SearchBot, PerplexityBot) and user-triggered fetchers decide whether your page can be cited in AI answers. Blocking training crawlers (GPTBot, ClaudeBot, CCBot) is a separate business choice.',
    'Allow the AI search and user agents in robots.txt. Training crawlers can stay blocked if you prefer.', 'high', S.aiBots);

  const htmlBot = botResults.filter((b) => b.name !== 'Googlebot');
  const blockedByServer = htmlBot.filter((b) => b.status === 0 || b.status >= 400 || (page.status === 200 && b.status !== 200));
  add('aeo', 'AI access', 'ai-firewall', 'Server / CDN serves the page to AI crawlers',
    blockedByServer.length === 0 ? 'pass' : blockedByServer.length === htmlBot.length ? 'fail' : 'warn',
    botResults.map((b) => `${b.name}: ${b.status || 'error'}`).join('; '),
    'Firewalls and CDNs (for example Cloudflare, which blocks AI crawlers by default for new domains since July 2025) can block AI bots even when robots.txt allows them. Caveat: this test spoofs the user-agent from our server, and some CDNs verify bots by IP, so a block here is a strong hint, not proof.',
    'Check your CDN / WAF bot settings and allow verified AI search crawlers.', 'high', S.cdnBots);

  // JavaScript dependency (the biggest AEO gap on modern sites).
  const rawWords = raw.wordCount;
  if (rendered) {
    const renWords = rendered.wordCount;
    const missing = Math.max(0, renWords - rawWords);
    const visiblePct = renWords ? Math.min(100, pct(rawWords, renWords)) : 100;
    add('aeo', 'AI access', 'js-dependency', 'Content is in the HTML (no JavaScript needed)',
      visiblePct >= 90 ? 'pass' : visiblePct >= 60 ? 'warn' : 'hidden',
      `${rawWords.toLocaleString()} words without JavaScript vs ${renWords.toLocaleString()} after rendering → AI crawlers see ${visiblePct}%` + (missing ? ` (${missing.toLocaleString()} words only appear with JS)` : ''),
      'Google renders JavaScript, but the major AI crawlers (GPTBot, ClaudeBot, PerplexityBot) fetch raw HTML and do not execute it, so JS-only content is invisible to them.',
      'Server-side render or pre-render the main content so it exists in the initial HTML.', 'high', S.jsAi);
  } else {
    add('aeo', 'AI access', 'js-dependency', 'Content is in the HTML (no JavaScript needed)',
      raw.appShell && rawWords < 150 ? 'hidden' : rawWords >= 150 ? 'pass' : 'warn',
      `${rawWords.toLocaleString()} words in the raw HTML${raw.appShell ? '; page looks like a JavaScript app shell' : ''}${renderRes.reason ? `; JS comparison not run: ${renderRes.reason}` : renderRes.error ? `; rendering failed: ${renderRes.error}` : ''}`,
      'The major AI crawlers do not execute JavaScript, so content must be present in the initial HTML.',
      'Server-side render or pre-render the main content.', 'high', S.jsAi);
  }

  add('aeo', 'AI access', 'llms-txt', 'llms.txt file is published', llmsFound ? 'pass' : 'warn',
    llmsFound ? `${origin}/llms.txt found (${words(llmsRes.body)} words)` : `No ${origin}/llms.txt`,
    'llms.txt is a proposed standard giving LLMs a curated Markdown map of your site. It is low effort, but no major AI provider has confirmed using it, so treat it as optional.',
    'Optionally add /llms.txt with a short site summary and links to your key pages.', 'low', S.llmsTxt);

  /* ---------------- LLMs / AEO: understanding ---------------- */
  const sem = raw.semantic;
  add('aeo', 'Machine readability', 'semantic-html', 'Semantic HTML landmarks are used',
    sem.main && (sem.article || sem.section) ? 'pass' : sem.main || sem.article ? 'warn' : 'fail',
    Object.entries(sem).map(([k, v]) => `<${k}>×${v}`).join(' '),
    'Landmarks such as <main> and <article> let parsers separate your content from navigation and boilerplate, so the right text gets extracted.',
    'Wrap the primary content in <main> (and <article> for posts) and keep nav/footer outside it.', 'medium', S.semantic);

  const structured = raw.lists + raw.tables;
  add('aeo', 'Machine readability', 'chunkable', 'Content uses lists and tables', structured >= 2 ? 'pass' : structured === 1 ? 'warn' : 'warn',
    `${raw.lists} content list(s), ${raw.tables} table(s)`,
    'Lists and tables are easy for LLMs to lift as self-contained answers (steps, comparisons, specs).',
    'Present steps, features and comparisons as lists or tables where it suits the content.', 'low', S.aiFeatures);

  const qHeads = raw.headings.filter((h) => h.level >= 2 && /\?\s*$|^(how|what|why|when|where|who|which|can|does|is|are|should)\b/i.test(h.text));
  add('aeo', 'Answer readiness', 'question-headings', 'Headings match questions people ask',
    qHeads.length >= 2 ? 'pass' : qHeads.length === 1 ? 'warn' : 'warn',
    qHeads.length ? `${qHeads.length} question-style headings, e.g. “${trunc(qHeads[0].text, 70)}”` : 'No question-style H2/H3 headings',
    'AI answers are generated for questions. Headings phrased the way people ask make it easy to match a passage to a query.',
    'Rephrase key H2/H3s as the questions your audience asks (e.g. “How much does X cost?”).', 'medium', S.aiFeatures);

  const leads = raw.sectionLeads.filter((s) => s.lead);
  const goodLeads = leads.filter((s) => s.words >= 15 && s.words <= 80);
  add('aeo', 'Answer readiness', 'answer-first', 'Sections open with a direct answer',
    !raw.sectionLeads.length ? 'warn' : pct(goodLeads.length, raw.sectionLeads.length) >= 50 ? 'pass' : 'warn',
    raw.sectionLeads.length ? `${goodLeads.length}/${raw.sectionLeads.length} H2/H3 sections start with a concise 15–80 word paragraph` : 'No H2/H3 sections to evaluate',
    'Passages that answer immediately after the heading are easier for answer engines to quote without needing surrounding context.',
    'Start each section with a 1–3 sentence answer, then add the detail.', 'medium', S.geo);

  const text = (rendered || raw).mainText;
  const stats = (text.match(/\b\d[\d,.]*\s?(%|percent|per cent|million|billion|k\b|\$|aud|usd)|\$\s?\d/gi) || []).length;
  const external = raw.links.filter((l) => !l.internal).length;
  add('aeo', 'Answer readiness', 'evidence', 'Claims backed by statistics and sources',
    stats >= 3 && external >= 2 ? 'pass' : stats + external >= 2 ? 'warn' : 'fail',
    `${stats} statistics / figures; ${external} outbound links to sources`,
    'In the GEO study (Aggarwal et al., KDD 2024), adding statistics, quotations and cited sources raised visibility in generative engine answers by up to ~40%.',
    'Add specific numbers, quotes from experts and links to credible sources that support your claims.', 'medium', S.geo);

  const re = raw.readability;
  add('aeo', 'Answer readiness', 'readability', 'Text is easy to read',
    re === null ? 'warn' : re >= 50 ? 'pass' : re >= 30 ? 'warn' : 'fail',
    re === null ? 'Not enough text to score' : `Flesch Reading Ease ${re} (${re >= 60 ? 'plain English' : re >= 50 ? 'fairly difficult' : re >= 30 ? 'difficult' : 'very difficult'})`,
    'Clear, plain sentences are easier for people and models to summarise accurately. (English-language formula.)',
    'Shorten sentences, use common words and define jargon.', 'low', S.readability);

  /* ---------------- LLMs / AEO: trust ---------------- */
  const entityTypes = sd.types.filter((t) => /Organization|LocalBusiness|Person|Corporation|Store|Restaurant/i.test(t));
  add('aeo', 'Trust & entity', 'entity', 'Organisation / author entity is described',
    entityTypes.length ? 'pass' : 'warn',
    entityTypes.length ? `Entity types: ${entityTypes.join(', ')}` : 'No Organization / Person / LocalBusiness schema',
    'Entity markup (name, logo, sameAs links to social and Wikipedia profiles) helps machines link your page to a known, trustworthy brand.',
    'Add Organization (or LocalBusiness/Person) JSON-LD with name, url, logo and sameAs.', 'medium', S.organization);

  add('aeo', 'Trust & entity', 'author', 'Author is identified', raw.author ? 'pass' : 'warn',
    raw.author ? `Author: ${trunc(raw.author, 60)}` : 'No author found (meta, schema or rel=author)',
    'Showing who created the content is a core part of Google’s “Who, How, Why” guidance and helps AI systems judge credibility.',
    'Add a visible byline linked to an author page, plus author in Article schema.', 'medium', S.helpful);

  add('aeo', 'Trust & entity', 'freshness', 'Publish / update dates are exposed',
    raw.dates.modified || raw.dates.published ? 'pass' : raw.dates.timeTags ? 'warn' : 'warn',
    [raw.dates.published && `published ${String(raw.dates.published).slice(0, 10)}`, raw.dates.modified && `modified ${String(raw.dates.modified).slice(0, 10)}`, raw.dates.timeTags && `${raw.dates.timeTags} <time> tag(s)`].filter(Boolean).join('; ') || 'No machine-readable dates',
    'Dates let search and AI systems prefer current information, which matters most for time-sensitive topics.',
    'Add datePublished / dateModified to your schema and a visible “Updated” date.', 'low', S.dates);

  const helpful = sd.types.filter((t) => /FAQPage|HowTo|Article|BlogPosting|NewsArticle|Product|Review|BreadcrumbList|QAPage|Recipe|Event|Service/i.test(t));
  add('aeo', 'Trust & entity', 'answer-schema', 'Content-type schema describes the page',
    helpful.length ? 'pass' : 'warn', helpful.length ? helpful.join(', ') : 'No Article / Product / FAQ / Breadcrumb schema',
    'Content-type schema states what the page is (article, product, FAQ) in a form machines read without guessing. Note: Google now shows FAQ rich results only for authoritative government and health sites, but the markup still describes the content.',
    'Add the schema that matches the page (Article, Product, Service, BreadcrumbList; FAQPage for genuine Q&A).', 'low', S.structuredData);

  /* ---------------- Not displayed ---------------- */
  if (raw.hiddenText.length) {
    add('aeo', 'Visibility', 'hidden-text', 'Text hidden from people but present in HTML', 'hidden',
      `${raw.hiddenText.length} hidden block(s), e.g. “${trunc(raw.hiddenText[0], 80)}”`,
      'Machines read this text but visitors do not see it until they interact (tabs, accordions, menus). That is fine for UI, but key answers should be visible, and deliberately hidden keyword text breaks Google’s spam policies.',
      'Make sure important answers are visible by default; remove any hidden keyword text.', 'low', S.hiddenText);
  }
  if (raw.iframes) {
    add('aeo', 'Visibility', 'iframes', 'Embedded iframes', 'hidden', `${raw.iframes} iframe(s): their content belongs to another URL and is not read as part of this page`,
      'Crawlers and LLM fetchers do not treat iframe content as this page’s text.',
      'Put the key information (transcripts, summaries, tables) directly in the page HTML.', 'low', S.aiFeatures);
  }
  const noAltHidden = noAlt.length;
  if (noAltHidden) {
    add('aeo', 'Visibility', 'images-invisible', 'Images LLMs cannot interpret', 'hidden',
      `${noAltHidden} image(s) with no alt text are invisible to text-based crawlers`,
      'LLM crawlers read text. An image without alt text, including text baked into an image, contributes nothing.',
      'Add alt text, and never put key information only inside images.', 'medium', S.imageAlt);
  }

  return buildReport({ ctx, checks, botResults, llmsFound, sitemapOk, sitemapUrl, origin });
}

function stripHash(u) { try { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); } catch { return u; } }

function score(list) {
  const scored = list.filter((c) => c.status in STATUS_SCORE);
  const total = scored.reduce((n, c) => n + IMPACT_WEIGHT[c.impact], 0);
  const got = scored.reduce((n, c) => n + IMPACT_WEIGHT[c.impact] * STATUS_SCORE[c.status], 0);
  return total ? Math.round((got / total) * 100) : 0;
}

function grade(s) {
  if (s >= 85) return { label: 'Strong', tone: 'pass' };
  if (s >= 65) return { label: 'Solid, with gaps', tone: 'warn' };
  if (s >= 45) return { label: 'At risk', tone: 'warn' };
  return { label: 'Critical', tone: 'fail' };
}

function summarise(checks, scores) {
  const order = { high: 0, medium: 1, low: 2 };
  const priority = (c) => IMPACT_WEIGHT[c.impact] * (1 - STATUS_SCORE[c.status]);
  const problems = checks.filter((c) => ['fail', 'hidden', 'warn'].includes(c.status))
    .sort((a, b) => priority(b) - priority(a) || IMPACT_WEIGHT[b.impact] - IMPACT_WEIGHT[a.impact] || STATUS_SCORE[a.status] - STATUS_SCORE[b.status]);
  const wins = checks.filter((c) => c.status === 'pass').sort((a, b) => order[a.impact] - order[b.impact]);
  const seoG = grade(scores.seo), aeoG = grade(scores.aeo);
  const top = problems[0];
  const answer = `Search visibility is ${seoG.label.toLowerCase()} (${scores.seo}/100) and AI-answer visibility is ${aeoG.label.toLowerCase()} (${scores.aeo}/100).` +
    (top ? ` The single biggest lever: ${top.title.charAt(0).toLowerCase() + top.title.slice(1)} (${top.found}).` : ' No major issues found.');
  return {
    answer,
    pillars: [
      { tone: 'pass', heading: 'What is working', points: wins.slice(0, 4).map((c) => ({ title: c.title, detail: c.found, area: c.area })) },
      { tone: 'fail', heading: 'What is holding it back', points: problems.slice(0, 4).map((c) => ({ id: c.id, title: c.title, detail: c.found, area: c.area, status: c.status })) },
      { tone: 'info', heading: 'Fix first', points: problems.filter((c) => c.impact !== 'low').slice(0, 4).map((c) => ({ id: c.id, title: c.fix, detail: c.title, area: c.area, impact: c.impact })) },
    ],
  };
}

function buildReport({ ctx, checks, botResults, llmsFound, sitemapOk, sitemapUrl, origin }) {
  const { page, raw, rendered, renderRes, robots, robotsFound, finalUrl } = ctx;
  const seoChecks = checks.filter((c) => c.area === 'seo');
  const aeoChecks = checks.filter((c) => c.area === 'aeo');
  const scores = { seo: score(seoChecks), aeo: score(aeoChecks) };
  scores.overall = Math.round((scores.seo + scores.aeo) / 2);
  const counts = (list) => ['pass', 'warn', 'fail', 'hidden'].reduce((o, s) => ({ ...o, [s]: list.filter((c) => c.status === s).length }), {});

  // Page map: prefer the rendered DOM and flag blocks AI crawlers miss.
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const rawNorm = norm(raw.bodyText);
  const blocks = (rendered || raw).blocks.map((b) => {
    let state = 'pass';
    if (b.hidden) state = 'hidden-ui';
    else if (b.issue) state = b.tag === 'iframe' || b.tag === 'video' ? 'hidden' : 'fail';
    const probe = norm(b.text).slice(0, 50);
    if (rendered && probe.length >= 4 && !['img', 'iframe', 'video', 'form'].includes(b.tag) && !rawNorm.includes(probe)) state = 'js-only';
    return { ...b, state };
  });

  return {
    url: page.finalUrl,
    requestedAt: new Date().toISOString(),
    fetch: { status: page.status, timeMs: page.timeMs, ttfbMs: page.ttfbMs, bytes: page.bytes, redirects: page.chain, server: page.headers.server || null, contentType: page.headers['content-type'] || null },
    scores, grades: { seo: grade(scores.seo), aeo: grade(scores.aeo), overall: grade(scores.overall) },
    counts: { seo: counts(seoChecks), aeo: counts(aeoChecks), all: counts(checks) },
    summary: summarise(checks, scores),
    checks,
    search: {
      title: raw.title, description: raw.description, url: page.finalUrl, favicon: raw.favicon,
      og: raw.og, twitter: raw.twitter, headings: raw.headings, schemaTypes: raw.jsonld.types,
      schema: raw.jsonld.blocks.filter((b) => b.ok).map((b) => b.data).slice(0, 5),
      canonical: raw.canonical, robotsMeta: raw.robotsMeta, lang: raw.lang,
      links: { total: raw.links.length, internal: raw.links.filter((l) => l.internal).length, external: raw.links.filter((l) => !l.internal).length },
      images: { total: raw.images.length, missingAlt: raw.images.filter((i) => !i.hasAlt).length },
      sitemap: { url: sitemapUrl, ok: sitemapOk }, robotsFound,
    },
    llm: {
      markdown: raw.markdown.slice(0, 60000),
      markdownTruncated: raw.markdown.length > 60000,
      rawWords: raw.wordCount,
      renderedWords: rendered ? rendered.wordCount : null,
      rendering: { available: !!renderRes.available, ran: !!renderRes.html, error: renderRes.error || renderRes.reason || null, screenshot: renderRes.screenshot || null },
      crawlers: robots.crawlers, botFetch: botResults, llmsTxt: llmsFound, origin,
      readability: raw.readability, description: raw.description, title: raw.title,
    },
    pageMap: blocks,
  };
}

module.exports = { analyse };
