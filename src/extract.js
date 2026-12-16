'use strict';
// Turns an HTML document into the facts the checks need, plus the
// Markdown view an LLM fetcher would read and a block-by-block page map.

const cheerio = require('cheerio');
const TurndownService = require('turndown');

const NOISE = 'script, style, template, svg, canvas, link, meta';

function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
function words(s) { const t = clean(s); return t ? t.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0; }

function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const m = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, m ? m.length : 1);
}

function fleschReadingEase(text) {
  const sentences = clean(text).split(/[.!?]+\s/).filter((s) => words(s) > 2);
  const ws = clean(text).split(' ').filter((w) => /[a-z]/i.test(w));
  if (sentences.length < 3 || ws.length < 100) return null;
  const syl = ws.reduce((n, w) => n + syllables(w), 0);
  return Math.round(206.835 - 1.015 * (ws.length / sentences.length) - 84.6 * (syl / ws.length));
}

function isHiddenEl($, el) {
  const $el = $(el);
  if ($el.is('[hidden]') || $el.attr('aria-hidden') === 'true') return true;
  const style = ($el.attr('style') || '').replace(/\s/g, '').toLowerCase();
  return style.includes('display:none') || style.includes('visibility:hidden');
}

function collectJsonLd($) {
  const blocks = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    try {
      blocks.push({ ok: true, data: JSON.parse(raw) });
    } catch (e) {
      blocks.push({ ok: false, error: e.message, snippet: raw.slice(0, 200) });
    }
  });
  const items = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node['@type']) items.push(node);
    if (node['@graph']) walk(node['@graph']);
    for (const [k, v] of Object.entries(node)) {
      if (k !== '@graph' && v && typeof v === 'object') walk(v);
    }
  };
  blocks.filter((b) => b.ok).forEach((b) => walk(b.data));
  const types = [...new Set(items.flatMap((i) => [].concat(i['@type'])).map(String))];
  return { blocks, items, types };
}

function makeTurndown() {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  td.remove(['script', 'style', 'template', 'svg', 'canvas', 'iframe', 'form', 'button', 'select', 'input', 'textarea']);
  td.addRule('img', {
    filter: 'img',
    replacement: (_c, node) => {
      const alt = clean(node.getAttribute('alt'));
      return alt ? `![${alt}]` : (node.hasAttribute('alt') ? '' : '![⚠ image with no alt text]');
    },
  });
  td.addRule('links', {
    filter: (node) => node.nodeName === 'A' && node.getAttribute('href'),
    replacement: (content) => content.trim() ? `[${content.trim()}]` : '',
  });
  td.addRule('tableCell', { filter: ['th', 'td'], replacement: (c) => ' ' + clean(c) + ' |' });
  td.addRule('tableRow', { filter: 'tr', replacement: (c) => '\n|' + c });
  return td;
}

/** Ordered list of content blocks for the visual page map. */
function pageBlocks($, root) {
  const blocks = [];
  // Full text for the LLM reading view, capped so huge pages stay a sane payload.
  let budget = 150000;
  const take = (t, max) => { const out = t.slice(0, Math.min(max, Math.max(0, budget))); budget -= out.length; return out; };
  const SEL = 'nav,h1,h2,h3,h4,h5,h6,p,ul,ol,table,img,picture,figure,video,iframe,form,blockquote,pre,dl';
  root.find(SEL).each((_, el) => {
    if (blocks.length >= 220) return false;
    const $el = $(el);
    const tag = el.tagName.toLowerCase();
    // skip nested duplicates (e.g. p inside blockquote, img inside picture/figure, nested lists)
    if (tag === 'nav') {
      if ($el.parents('nav').length) return;
      const ls = $el.find('a').map((_, a) => clean($(a).text())).get().filter(Boolean);
      if (!ls.length) return;
      blocks.push({ tag, region: 'nav', hidden: isHiddenEl($, el), items: ls.length, text: ls.slice(0, 8).join(', ').slice(0, 140) });
      return;
    }
    if ($el.parents('nav').length) return;
    if ($el.parents('blockquote,figure,picture,table,li,pre,dl').length && !/^h\d$/.test(tag)) return;
    if (tag === 'img' && $el.parents('a').length && blocks.length && blocks[blocks.length - 1].tag === 'img') return;
    const hidden = isHiddenEl($, el) || $el.parents('[hidden],[aria-hidden="true"]').length > 0 ||
      $el.parents().toArray().some((p) => isHiddenEl($, p));
    const region = $el.closest('header,nav,main,article,aside,footer').prop('tagName');
    const b = { tag, region: region ? region.toLowerCase() : 'body', hidden };
    if (/^h\d$/.test(tag)) {
      b.text = clean($el.text()).slice(0, 140);
      b.full = take(clean($el.text()), 400);
      b.level = Number(tag[1]);
      b.issue = b.text ? null : 'Empty heading';
    } else if (tag === 'img' || tag === 'picture' || tag === 'figure') {
      const img = tag === 'img' ? $el : $el.find('img').first();
      const alt = img.attr('alt');
      b.text = alt ? clean(alt).slice(0, 120) : '';
      b.issue = alt === undefined ? 'Image has no alt attribute, so LLMs and screen readers get nothing' : null;
      b.decorative = alt !== undefined && !clean(alt);
      if (tag === 'figure') b.text = clean($el.find('figcaption').text()).slice(0, 120) || b.text;
      b.tag = 'img';
    } else if (tag === 'iframe' || tag === 'video') {
      b.text = $el.attr('title') || $el.attr('src') || '';
      b.issue = 'Embedded content is not read by most crawlers. Add a transcript or summary in the HTML.';
    } else if (tag === 'form') {
      b.text = clean($el.find('label,button,[type=submit]').map((_, x) => $(x).text() || $(x).attr('value')).get().join(', ')).slice(0, 100) || 'Form';
    } else if (tag === 'table') {
      b.text = clean($el.find('caption,th').first().text() || $el.text()).slice(0, 120);
      b.rows = $el.find('tr').length;
      b.list = $el.find('tr').slice(0, 12).map((_, tr) => take($(tr).find('th,td').map((_, c) => clean($(c).text())).get().join(' | '), 300)).get();
    } else if (tag === 'ul' || tag === 'ol' || tag === 'dl') {
      b.items = $el.children('li,dt').length;
      b.text = clean($el.children().first().text()).slice(0, 120);
      b.list = $el.children('li,dt,dd').slice(0, 30).map((_, li) => take(clean($(li).text()), 300)).get();
      if (b.items === 0) return;
    } else {
      b.text = clean($el.text()).slice(0, 160);
      b.full = take(clean($el.text()), 2000);
      b.words = words($el.text());
      if (!b.text) return;
    }
    blocks.push(b);
  });
  return blocks;
}

function extract(html, pageUrl) {
  const $ = cheerio.load(html || '', { scriptingEnabled: false });
  const base = new URL($('base[href]').attr('href') || pageUrl, pageUrl);
  const host = new URL(pageUrl).hostname.replace(/^www\./, '');

  const meta = (name) => clean($(`meta[name="${name}" i]`).attr('content') || '') || null;
  const prop = (p) => clean($(`meta[property="${p}" i]`).attr('content') || '') || null;

  const og = {};
  $('meta[property^="og:"]').each((_, el) => { og[$(el).attr('property').toLowerCase()] = clean($(el).attr('content')); });
  const twitter = {};
  $('meta[name^="twitter:"]').each((_, el) => { twitter[$(el).attr('name').toLowerCase()] = clean($(el).attr('content')); });

  const headings = [];
  $('h1,h2,h3,h4,h5,h6').each((_, el) => {
    headings.push({ level: Number(el.tagName[1]), text: clean($(el).text()), hidden: isHiddenEl($, el) });
  });

  const images = [];
  $('img').each((_, el) => {
    const $el = $(el);
    const src = $el.attr('src') || $el.attr('data-src') || $el.attr('srcset')?.split(' ')[0] || '';
    images.push({
      src: src ? safeUrl(src, base) : '', alt: $el.attr('alt'),
      hasAlt: $el.attr('alt') !== undefined, width: $el.attr('width'), height: $el.attr('height'),
      lazy: $el.attr('loading') === 'lazy',
    });
  });

  const links = [];
  $('a[href]').each((_, el) => {
    const $el = $(el);
    const href = $el.attr('href').trim();
    if (/^(javascript:|mailto:|tel:|#)/i.test(href) || !href) return;
    const abs = safeUrl(href, base);
    if (!abs) return;
    const h = new URL(abs).hostname.replace(/^www\./, '');
    const text = clean($el.text()) || clean($el.attr('aria-label')) || clean($el.find('img').attr('alt'));
    links.push({ href: abs, text, internal: h === host, nofollow: /nofollow/i.test($el.attr('rel') || '') });
  });

  const jsonld = collectJsonLd($);
  const microdata = $('[itemscope][itemtype]').map((_, el) => $(el).attr('itemtype')).get();

  // Body text as a non-rendering crawler gets it.
  const $body = $('body').clone();
  $body.find(NOISE).remove();
  const bodyText = clean($body.text());

  // Main content area (prefer <main>/<article>).
  const mainSel = $('main').length ? 'main' : $('article').length ? 'article' : $('[role="main"]').length ? '[role="main"]' : 'body';
  const $main = $(mainSel).first().clone();
  $main.find(NOISE).remove();
  const mainText = clean($main.text());

  // Hidden text (exists in HTML but not displayed to people).
  const hiddenText = [];
  $('body [hidden], body [aria-hidden="true"], body [style*="display:none"], body [style*="display: none"], body [style*="visibility:hidden"], body [style*="visibility: hidden"]').each((_, el) => {
    if ($(el).is(NOISE) || $(el).parents('[hidden],[aria-hidden="true"]').length) return;
    const t = clean($(el).clone().find(NOISE).remove().end().text());
    if (words(t) >= 4) hiddenText.push(t.slice(0, 160));
  });

  // Markdown view of what an LLM reads.
  let markdown = '';
  try {
    const $mdRoot = $('body').clone();
    $mdRoot.find(NOISE + ', noscript').remove();
    markdown = makeTurndown().turndown($.html($mdRoot) || '').replace(/\n{3,}/g, '\n\n').trim();
  } catch { markdown = bodyText; }

  // Paragraph that follows each H2/H3 (answer-first check).
  const sectionLeads = [];
  $('h2,h3').each((_, el) => {
    const next = $(el).nextAll('p').first();
    const between = $(el).nextUntil(next).filter('h1,h2,h3').length;
    const t = next.length && !between ? clean(next.text()) : '';
    sectionLeads.push({ heading: clean($(el).text()), lead: t.slice(0, 220), words: words(t) });
  });

  const dates = {
    published: prop('article:published_time') || jsonld.items.map((i) => i.datePublished).find(Boolean) || null,
    modified: prop('article:modified_time') || jsonld.items.map((i) => i.dateModified).find(Boolean) || null,
    timeTags: $('time[datetime]').length,
  };
  const ldAuthor = jsonld.items.map((i) => i.author).find(Boolean);
  const author = meta('author') || (ldAuthor && [].concat(ldAuthor).map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(', ')) ||
    clean($('[rel="author"], .author, [itemprop="author"]').first().text()) || null;

  return {
    title: clean($('head title').first().text()) || null,
    titleCount: $('head title').length,
    description: meta('description'),
    descriptionCount: $('meta[name="description" i]').length,
    canonical: $('link[rel="canonical"]').attr('href') ? safeUrl($('link[rel="canonical"]').attr('href'), base) : null,
    canonicalCount: $('link[rel="canonical"]').length,
    robotsMeta: [meta('robots'), meta('googlebot')].filter(Boolean).join(', ') || null,
    viewport: meta('viewport'),
    lang: $('html').attr('lang') || null,
    charset: $('meta[charset]').attr('charset') || ($('meta[http-equiv="content-type" i]').attr('content') || '').split('charset=')[1] || null,
    favicon: $('link[rel~="icon"]').attr('href') ? safeUrl($('link[rel~="icon"]').attr('href'), base) : null,
    hreflang: $('link[rel="alternate"][hreflang]').map((_, el) => ({ lang: $(el).attr('hreflang'), href: $(el).attr('href') })).get(),
    og, twitter, headings, images, links, jsonld, microdata,
    semantic: Object.fromEntries(['main', 'article', 'nav', 'header', 'footer', 'section', 'aside'].map((t) => [t, $(t).length])),
    lists: $('ul,ol').filter((_, el) => $(el).children('li').length >= 2 && !$(el).closest('nav,header,footer').length).length,
    tables: $('table').filter((_, el) => $(el).find('tr').length >= 2).length,
    iframes: $('iframe').length,
    noscriptText: words($('noscript').text()),
    hiddenText,
    bodyText, mainText, mainSel,
    wordCount: words(bodyText),
    mainWordCount: words(mainText),
    readability: fleschReadingEase(mainText),
    markdown,
    sectionLeads,
    dates, author,
    htmlBytes: Buffer.byteLength(html || ''),
    textRatio: html ? Math.round((Buffer.byteLength(bodyText) / Buffer.byteLength(html)) * 1000) / 10 : 0,
    scripts: $('script[src]').length,
    inlineScriptBytes: $('script:not([src])').toArray().reduce((n, el) => n + $(el).text().length, 0),
    appShell: /<div[^>]+id=["'](root|app|__next|__nuxt|svelte)["'][^>]*>\s*<\/div>/i.test(html || ''),
    blocks: pageBlocks($, $('body')),
  };
}

function safeUrl(href, base) { try { return new URL(href, base).href; } catch { return null; } }

module.exports = { extract, words, clean };
