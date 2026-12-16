'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHref = (u) => (/^https?:\/\//i.test(u || '') ? esc(u) : '#');

  const STATUS = {
    pass: { label: 'Working', icon: '<path d="M5 12.5l4.5 4.5L19 7.5"/>' },
    warn: { label: 'Needs work', icon: '<path d="M12 8v5"/><path d="M12 16.5v.5"/>' },
    fail: { label: 'Not working', icon: '<path d="M7 7l10 10M17 7L7 17"/>' },
    hidden: { label: 'Not visible', icon: '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.6 3.2M6.4 7.6A16.6 16.6 0 0 0 3 12s4 6 9 6a8.6 8.6 0 0 0 4-1"/>' },
    info: { label: 'Info', icon: '<path d="M12 11v6"/><path d="M12 7.5v.5"/>' },
  };
  const BLOCK_STATE = {
    pass: { label: 'Visible to all crawlers', tone: 'pass' },
    fail: { label: 'Problem', tone: 'fail' },
    hidden: { label: 'Not read by crawlers', tone: 'hidden' },
    'js-only': { label: 'JavaScript only: AI crawlers miss it', tone: 'hidden' },
    'hidden-ui': { label: 'Hidden from visitors', tone: 'info' },
  };
  const ICONS = {
    map: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 21V9"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    ai: '<path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/>',
    list: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
  };
  const svg = (p, cls = '') => `<svg viewBox="0 0 24 24" class="${cls}" aria-hidden="true">${p}</svg>`;

  const form = $('#form'), urlInput = $('#url'), errorEl = $('#error'), hero = $('#hero');
  const loading = $('#loading'), results = $('#results'), goBtn = $('#go');
  let report = null;

  // AEST (Queensland: UTC+10 all year, no daylight saving)
  const aest = (iso) => new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Brisbane', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) + ' AEST';

  /* ---------- Submit ---------- */
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = urlInput.value.trim();
    if (!url) return;
    errorEl.hidden = true;
    goBtn.disabled = true;
    hero.hidden = true; results.hidden = true; loading.hidden = false;
    $('#topActions').hidden = true;
    $('#loadingUrl').textContent = url;
    const stepTimer = animateSteps();
    try {
      const res = await fetch('/api/analyse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, render: $('#render').checked }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analysis failed');
      report = data;
      history.replaceState(null, '', '?url=' + encodeURIComponent(url));
      renderReport(data);
    } catch (err) {
      hero.hidden = false;
      errorEl.textContent = `Could not analyse that page: ${err.message}`;
      errorEl.hidden = false;
    } finally {
      clearInterval(stepTimer);
      loading.hidden = true;
      goBtn.disabled = false;
    }
  });

  function animateSteps() {
    const items = [...document.querySelectorAll('#steps li')];
    items.forEach((li) => li.className = '');
    let i = 0;
    items[0].className = 'active';
    return setInterval(() => {
      if (i < items.length - 1) { items[i].className = 'done'; i++; items[i].className = 'active'; }
    }, 2200);
  }

  $('#newBtn').addEventListener('click', () => {
    results.hidden = true; hero.hidden = false; $('#topActions').hidden = true;
    history.replaceState(null, '', '/'); urlInput.focus(); window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#printBtn').addEventListener('click', () => window.print());
  window.addEventListener('beforeprint', () => document.querySelectorAll('details.check').forEach((d) => d.open = true));

  /* ---------- Report ---------- */
  function renderReport(r) {
    $('#topActions').hidden = false;
    results.innerHTML = `
      ${summaryCard(r)}
      ${mintoCard(r)}
      <nav class="tabs" role="tablist">
        ${tabBtn('map', 'Page as a whole', ICONS.map, null, true)}
        ${tabBtn('search', 'Search engines', ICONS.search, r.counts.seo)}
        ${tabBtn('ai', 'LLMs & AI answers', ICONS.ai, r.counts.aeo)}
        ${tabBtn('all', 'All checks', ICONS.list, r.counts.all)}
      </nav>
      <div class="panel" id="panel-map" role="tabpanel">${mapPanel(r)}</div>
      <div class="panel" id="panel-search" role="tabpanel" hidden>${searchPanel(r)}</div>
      <div class="panel" id="panel-ai" role="tabpanel" hidden>${aiPanel(r)}</div>
      <div class="panel" id="panel-all" role="tabpanel" hidden>${allPanel(r)}</div>`;
    results.hidden = false;
    wire();
    requestAnimationFrame(() => document.querySelectorAll('.ring').forEach((el) => el.style.setProperty('--v', el.dataset.v)));
    window.scrollTo({ top: 0 });
  }

  function tabBtn(id, label, icon, counts, selected = false) {
    const bad = counts ? counts.fail + counts.hidden : 0;
    return `<button class="tab" role="tab" data-tab="${id}" aria-selected="${selected}">${svg(icon)}${label}${counts ? `<span class="count ${bad ? 'bg-fail' : 'bg-pass'}">${bad ? bad + ' issues' : 'clear'}</span>` : ''}</button>`;
  }

  function tone(score) { return score >= 85 ? 'pass' : score >= 45 ? 'warn' : 'fail'; }

  function ring(label, score, grade) {
    const t = tone(score);
    return `<div class="ring-card">
      <div class="ring" data-v="${score}" style="--c: var(--${t})"><b>${score}<small>/ 100</small></b></div>
      <div class="label">${label}</div>
      <span class="grade bg-${grade.tone}">${esc(grade.label)}</span>
    </div>`;
  }

  function summaryCard(r) {
    const c = r.counts.all, total = c.pass + c.warn + c.fail + c.hidden;
    const w = (n) => (total ? (n / total) * 100 : 0).toFixed(2) + '%';
    return `<section class="card summary">
      <div class="summary-meta">
        <div class="kicker">Report for</div>
        <h2 class="url">${esc(r.url)}</h2>
        <div class="meta">
          <span class="chip">HTTP ${r.fetch.status}</span>
          <span class="chip">${(r.fetch.timeMs / 1000).toFixed(2)}s load</span>
          <span class="chip">${(r.fetch.bytes / 1024).toFixed(0)} KB HTML</span>
          <span class="chip">${esc(aest(r.requestedAt))}</span>
        </div>
        <div class="bar" title="Share of checks by status">
          <span class="pass" style="width:${w(c.pass)}"></span><span class="warn" style="width:${w(c.warn)}"></span>
          <span class="fail" style="width:${w(c.fail)}"></span><span class="hidden" style="width:${w(c.hidden)}"></span>
        </div>
        <div class="legend">
          <span class="lg pass"><i></i>${c.pass} working</span><span class="lg warn"><i></i>${c.warn} need work</span>
          <span class="lg fail"><i></i>${c.fail} not working</span><span class="lg hidden"><i></i>${c.hidden} not visible</span>
        </div>
      </div>
      <div class="rings">
        ${ring('Overall', r.scores.overall, r.grades.overall)}
        ${ring('Search engines', r.scores.seo, r.grades.seo)}
        ${ring('LLMs & AI', r.scores.aeo, r.grades.aeo)}
      </div>
    </section>`;
  }

  function mintoCard(r) {
    const s = r.summary;
    const icons = { pass: STATUS.pass.icon, fail: STATUS.fail.icon, info: '<path d="M5 12h14M13 6l6 6-6 6"/>' };
    return `<section class="card minto">
      <div class="kicker">Bottom line</div>
      <p class="answer">${esc(s.answer)}</p>
      <div class="pillars">
        ${s.pillars.map((p) => `<div class="pillar ${p.tone}">
          <h3>${svg(icons[p.tone])}${esc(p.heading)}</h3>
          ${p.points.length ? `<ol>${p.points.map((pt) => `<li><b><span class="area-tag ${pt.area}">${pt.area === 'seo' ? 'SEARCH' : 'AI'}</span>${esc(pt.title)}</b><span>${esc(pt.detail)}</span></li>`).join('')}</ol>` : '<p class="empty">Nothing to show.</p>'}
        </div>`).join('')}
      </div>
    </section>`;
  }

  /* ---------- Page map ---------- */
  function mapPanel(r) {
    const blocks = r.pageMap;
    const counts = blocks.reduce((o, b) => ((o[b.state] = (o[b.state] || 0) + 1), o), {});
    let lastRegion = null;
    const rows = blocks.map((b) => {
      const st = BLOCK_STATE[b.state] || BLOCK_STATE.pass;
      const sep = b.region !== lastRegion ? `<div class="region-sep" data-region>${esc(b.region === 'body' ? 'page body' : b.region)}</div>` : '';
      lastRegion = b.region;
      const label = b.tag === 'img' ? (b.text ? `Image: “${esc(b.text)}”` : b.decorative ? '<em>Decorative image (alt="")</em>' : '<em>Image with no alt text</em>')
        : b.tag === 'ul' || b.tag === 'ol' || b.tag === 'dl' ? `${b.items} items: ${esc(b.text)}`
        : b.tag === 'nav' ? `Navigation (${b.items} links): ${esc(b.text)}`
        : b.tag === 'table' ? `Table (${b.rows} rows): ${esc(b.text)}`
        : esc(b.text) || '<em>(empty)</em>';
      const why = b.state === 'pass' ? '' : `<span class="why">${esc(b.issue && b.state !== 'js-only' ? shortIssue(b) : st.label)}</span>`;
      return `${sep}<div class="blk s-${b.state} ${b.tag}" data-state="${b.state}" title="${esc(b.issue || st.label)}"><span class="tag">${esc(b.tag)}</span><span class="txt">${label}</span>${why}</div>`;
    }).join('');

    const filterBtn = (key, label, t) => counts[key] ? `<button class="filter t-${t}" data-filter="${key}" aria-pressed="false"><i></i>${label} · ${counts[key]}</button>` : '';
    const L = r.llm;
    const vis = L.renderedWords ? Math.min(100, Math.round((L.rawWords / L.renderedWords) * 100)) : null;
    return `<section class="card">
      <h2>Your page as a whole</h2>
      <p class="sub">Every content block in page order, coloured by whether crawlers can use it.${L.rendering.ran ? ' Built from the JavaScript-rendered page and compared with the raw HTML that AI crawlers receive.' : ' Built from the raw HTML.'}</p>
      <div class="map-wrap">
        <div>
          <div class="filters">
            <button class="filter" data-filter="all" aria-pressed="true">All · ${blocks.length}</button>
            ${filterBtn('pass', 'Visible', 'pass')}${filterBtn('fail', 'Problem', 'fail')}${filterBtn('js-only', 'JS only', 'hidden')}${filterBtn('hidden', 'Not read', 'hidden')}${filterBtn('hidden-ui', 'Hidden from visitors', 'info')}
          </div>
          <div class="pagemap" id="pagemap">${rows || '<p class="empty">No content blocks found in the HTML.</p>'}</div>
        </div>
        <aside style="display:grid;gap:14px">
          <div class="grid-2" style="gap:12px">
            <div class="stat"><div class="n t-pass">${counts.pass || 0}</div><div class="l">blocks visible to every crawler</div></div>
            <div class="stat"><div class="n t-fail">${counts.fail || 0}</div><div class="l">blocks with a problem</div></div>
            <div class="stat"><div class="n t-hidden">${(counts['js-only'] || 0) + (counts.hidden || 0)}</div><div class="l">blocks AI crawlers can’t read</div></div>
            <div class="stat"><div class="n">${vis === null ? '—' : vis + '%'}</div><div class="l">of text visible without JavaScript</div></div>
          </div>
          ${L.rendering.screenshot ? `<div><div class="kicker" style="margin-bottom:8px">Rendered (mobile, above the fold)</div><img class="shot" src="${L.rendering.screenshot}" alt="Screenshot of the rendered page"></div>` : `<div class="well" style="font-size:13px;color:var(--text-2)">${esc(L.rendering.error || 'JavaScript rendering was switched off for this run, so JS-only content cannot be detected.')}</div>`}
          <div class="legend" style="display:grid;gap:8px">
            <span class="lg pass"><i></i>Working: readable by search engines and LLMs</span>
            <span class="lg fail"><i></i>Not working: e.g. image without alt text, empty heading</span>
            <span class="lg hidden"><i></i>Not visible: needs JavaScript or lives in an embed</span>
            <span class="lg info"><i></i>Hidden from visitors (tabs, menus, aria-hidden)</span>
          </div>
        </aside>
      </div>
    </section>`;
  }
  function shortIssue(b) {
    if (b.tag === 'img') return 'No alt text';
    if (b.tag === 'iframe' || b.tag === 'video') return 'Embed: not read';
    return b.issue;
  }

  /* ---------- Search engines ---------- */
  function searchPanel(r) {
    const s = r.search;
    let host = ''; try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch {}
    const crumbs = (() => { try { const u = new URL(s.url); return [u.hostname, ...u.pathname.split('/').filter(Boolean)].join(' › '); } catch { return s.url; } })();
    const t = s.title ? (s.title.length > 60 ? s.title.slice(0, 58) + '…' : s.title) : null;
    const d = s.description ? (s.description.length > 158 ? s.description.slice(0, 155) + '…' : s.description) : null;
    const ogImg = s.og['og:image'];
    const headingTone = (h, i, arr) => !h.text ? 'fail' : (i && h.level > arr[i - 1].level + 1) ? 'warn' : h.level === 1 && arr.filter((x) => x.level === 1).length > 1 ? 'warn' : 'pass';
    return `
      <div class="grid-2">
        <section class="card">
          <h2>Search result preview</h2>
          <p class="sub">How your listing is likely to appear in a results page. Search engines may rewrite titles and snippets.</p>
          <div class="serp">
            <div class="site">
              <div class="fav">${s.favicon && /^https?:/i.test(s.favicon) ? `<img src="${esc(s.favicon)}" alt="" onerror="this.remove()">` : ''}</div>
              <div><div class="sname">${esc(s.og['og:site_name'] || host)}</div><div class="surl">${esc(crumbs)}</div></div>
            </div>
            <div class="stitle">${t ? esc(t) : '<span class="missing">No title tag: the search engine will invent one</span>'}</div>
            <div class="sdesc">${d ? esc(d) : '<span class="missing">No meta description: a snippet will be pulled from page text</span>'}</div>
          </div>
        </section>
        <section class="card">
          <h2>Social & chat link preview</h2>
          <p class="sub">What appears when the link is shared or unfurled (Open Graph).</p>
          <div class="social">
            <div class="img" style="${ogImg && /^https?:/i.test(ogImg) ? `background-image:url('${esc(ogImg).replace(/'/g, '%27')}')` : ''}">${ogImg ? '' : '<span class="t-fail">No og:image</span>'}</div>
            <div class="body">
              <div class="dom">${esc(host)}</div>
              <div class="t">${esc(s.og['og:title'] || s.title || '') || '<span class="t-fail">No og:title</span>'}</div>
              <div class="d">${esc(s.og['og:description'] || s.description || '') || '<span class="t-fail">No og:description</span>'}</div>
            </div>
          </div>
        </section>
      </div>
      <div class="grid-2">
        <section class="card">
          <h2>Heading outline</h2>
          <p class="sub">The structure crawlers use to understand topics. Green is well formed, amber skips a level or duplicates the H1, red is empty.</p>
          <div class="well outline">${s.headings.length ? s.headings.map((h, i, a) => `<div style="padding-left:${(h.level - 1) * 16 + 8}px"><code class="t-${headingTone(h, i, a)}">H${h.level}</code><span class="t-${headingTone(h, i, a) === 'pass' ? '' : headingTone(h, i, a)}">${esc(h.text) || '(empty heading)'}</span></div>`).join('') : '<p class="empty t-fail">No headings found.</p>'}</div>
        </section>
        <section class="card">
          <h2>Crawl facts</h2>
          <p class="sub">The signals search engines read before ranking anything.</p>
          <div class="grid-3">
            ${fact('Canonical', s.canonical ? 'Set' : 'Missing', s.canonical ? 'pass' : 'warn')}
            ${fact('Robots meta', s.robotsMeta || 'Default (index)', /noindex/i.test(s.robotsMeta || '') ? 'fail' : 'pass')}
            ${fact('robots.txt', s.robotsFound ? 'Found' : 'Missing', s.robotsFound ? 'pass' : 'warn')}
            ${fact('Sitemap', s.sitemap.ok ? 'Found' : 'Missing', s.sitemap.ok ? 'pass' : 'warn')}
            ${fact('Language', s.lang || 'Missing', s.lang ? 'pass' : 'warn')}
            ${fact('Links', `${s.links.internal} int · ${s.links.external} ext`, s.links.internal ? 'pass' : 'warn')}
            ${fact('Images', `${s.images.total - s.images.missingAlt}/${s.images.total} with alt`, s.images.missingAlt ? 'warn' : 'pass')}
            ${fact('Schema', s.schemaTypes.length ? s.schemaTypes.length + ' types' : 'None', s.schemaTypes.length ? 'pass' : 'warn')}
            ${fact('Response', (r.fetch.ttfbMs / 1000).toFixed(2) + 's', r.fetch.ttfbMs <= 800 ? 'pass' : 'warn')}
          </div>
          ${s.schemaTypes.length ? `<div class="meta" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:14px">${s.schemaTypes.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}
        </section>
      </div>
      ${checksSection(r.checks.filter((c) => c.area === 'seo'), 'Search engine checks', 'Grouped by what search engines evaluate. Expand any row for why it matters and how to fix it.')}`;
  }
  function fact(label, value, t) {
    return `<div class="stat"><div class="l">${esc(label)}</div><div class="t-${t}" style="font-weight:700;font-size:14px;margin-top:4px;word-break:break-word">${esc(value)}</div></div>`;
  }

  /* ---------- LLMs ---------- */
  function aiPanel(r) {
    const L = r.llm;
    const groups = { 'ai-search': 'AI search', 'ai-user': 'User-triggered', 'ai-training': 'Training', search: 'Search engine' };
    const vis = L.renderedWords ? Math.min(100, Math.round((L.rawWords / L.renderedWords) * 100)) : null;
    const vt = vis === null ? 'info' : vis >= 90 ? 'pass' : vis >= 60 ? 'warn' : 'hidden';
    return `
      <section class="card">
        <h2>Can AI crawlers get in?</h2>
        <p class="sub">robots.txt rules for each crawler, plus a live request using each bot's user-agent to catch CDN / firewall blocks.</p>
        <div class="bots">
          ${L.crawlers.map((c) => `<div class="bot ${c.allowed ? '' : 'blocked'}" title="${esc(c.rule || c.note || 'No matching rule')}">
            <div class="top"><b>${esc(c.token)}</b><span class="st">${c.allowed ? 'Allowed' : 'Blocked'}</span></div>
            <div class="p">${esc(c.owner)} · ${esc(c.purpose)}</div>
            <span class="k">${groups[c.kind] || c.kind}</span>${c.rule ? ` <span class="k">${esc(c.rule)}</span>` : ''}
          </div>`).join('')}
        </div>
        <div class="meta" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:16px">
          ${L.botFetch.map((b) => `<span class="chip ${b.status === 200 ? 'bg-pass' : 'bg-fail'}">Live fetch as ${esc(b.name)}: ${b.status || 'error'}</span>`).join('')}
          <span class="chip ${L.llmsTxt ? 'bg-pass' : 'bg-warn'}">llms.txt ${L.llmsTxt ? 'found' : 'not found'}</span>
        </div>
      </section>
      <section class="card">
        <h2>How much of the page do AI crawlers see?</h2>
        <p class="sub">Google renders JavaScript; GPTBot, ClaudeBot and PerplexityBot read only the raw HTML.</p>
        ${vis === null ? `<div class="well" style="font-size:14px;color:var(--text-2)">${L.rawWords.toLocaleString()} words in the raw HTML. ${esc(L.rendering.error || 'Turn on “Render JavaScript” to compare with the rendered page.')}</div>` : `
        <div class="meter">
          <div class="track"><div class="fill" style="width:${vis}%;background:linear-gradient(90deg,var(--${vt}),color-mix(in srgb,var(--${vt}) 60%,#fff))"></div></div>
          <div class="rows"><span><b class="t-${vt}" style="font-size:20px">${vis}%</b> visible without JavaScript</span><span>${L.rawWords.toLocaleString()} words in raw HTML (AI crawlers) · ${L.renderedWords.toLocaleString()} words rendered (Google)</span></div>
        </div>`}
      </section>
      <section class="card">
        <div class="toolbar">
          <div><h2>What an LLM reads</h2><p class="sub" style="margin:0">The raw HTML converted to Markdown, which is roughly what an AI fetcher passes to the model. Navigation and boilerplate included, as the model receives them.</p></div>
          <button class="btn-ghost copy" id="copyMd" type="button">Copy Markdown</button>
        </div>
        <pre class="md well" id="md">${highlightMd(L.markdown)}${L.markdownTruncated ? '\n\n… (truncated)' : ''}</pre>
      </section>
      ${checksSection(r.checks.filter((c) => c.area === 'aeo'), 'LLM & AI answer checks', 'Access, machine readability, answer readiness and trust signals.')}`;
  }
  function highlightMd(md) {
    return esc(md || '(No readable text in the raw HTML. AI crawlers see an empty page.)')
      .replace(/^(#{1,6} .*)$/gm, '<span class="h">$1</span>')
      .replace(/!\[⚠ image with no alt text\]/g, '<span class="warn-img">![⚠ image with no alt text]</span>')
      .replace(/\[([^\]\n]{1,120})\]/g, '<span class="lnk">[$1]</span>');
  }

  /* ---------- Checks ---------- */
  function checkRow(c) {
    const st = STATUS[c.status] || STATUS.info;
    return `<details class="check ${c.status}" data-status="${c.status}">
      <summary>
        <span class="ic">${svg(st.icon)}</span>
        <div><div class="ttl">${esc(c.title)}</div><div class="fnd">${esc(c.found)}</div></div>
        <div class="badges"><span class="pill bg-${c.status}">${st.label}</span>${svg(ICONS.chev, 'chev')}</div>
      </summary>
      <div class="more">
        <p><b>Why it matters:</b> ${esc(c.why)}</p>
        ${c.fix ? `<div class="fix"><b>Fix:</b> ${esc(c.fix)}</div>` : ''}
        <div class="src">Impact: <b>${esc(c.impact)}</b> · Source: <a href="${safeHref(c.source?.url)}" target="_blank" rel="noopener">${esc(c.source?.label)}</a></div>
      </div>
    </details>`;
  }
  function checksSection(list, title, sub) {
    const cats = [...new Set(list.map((c) => c.category))];
    return `<section class="card">
      <h2>${esc(title)}</h2><p class="sub">${esc(sub)}</p>
      ${cats.map((cat) => {
        const items = list.filter((c) => c.category === cat);
        const ok = items.filter((c) => c.status === 'pass').length;
        return `<div class="cat"><div class="cat-title"><span>${esc(cat)}</span><span class="${ok === items.length ? 't-pass' : 't-warn'}">${ok}/${items.length} working</span></div>${items.map(checkRow).join('')}</div>`;
      }).join('')}
    </section>`;
  }
  function allPanel(r) {
    const order = { fail: 0, hidden: 1, warn: 2, pass: 3, info: 4 };
    const imp = { high: 0, medium: 1, low: 2 };
    const sorted = [...r.checks].sort((a, b) => order[a.status] - order[b.status] || imp[a.impact] - imp[b.impact]);
    const c = r.counts.all;
    return `<section class="card">
      <h2>Every check, worst first</h2>
      <p class="sub">Filter by status. Each row says what was found, why it matters, the fix and a source.</p>
      <div class="filters" id="checkFilters">
        <button class="filter" data-cf="all" aria-pressed="true">All · ${r.checks.length}</button>
        <button class="filter t-fail" data-cf="fail" aria-pressed="false"><i></i>Not working · ${c.fail}</button>
        <button class="filter t-hidden" data-cf="hidden" aria-pressed="false"><i></i>Not visible · ${c.hidden}</button>
        <button class="filter t-warn" data-cf="warn" aria-pressed="false"><i></i>Needs work · ${c.warn}</button>
        <button class="filter t-pass" data-cf="pass" aria-pressed="false"><i></i>Working · ${c.pass}</button>
      </div>
      <div class="cat" id="allChecks">${sorted.map((x) => checkRow(x).replace('<div class="ttl">', `<div class="ttl"><span class="area-tag ${x.area}">${x.area === 'seo' ? 'SEARCH' : 'AI'}</span>`)).join('')}</div>
    </section>`;
  }

  /* ---------- Interactions ---------- */
  function wire() {
    results.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
      results.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', x === t));
      results.querySelectorAll('.panel').forEach((p) => p.hidden = p.id !== 'panel-' + t.dataset.tab);
    }));
    results.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      const f = b.dataset.filter;
      results.querySelectorAll('#pagemap .blk').forEach((el) => el.hidden = f !== 'all' && el.dataset.state !== f);
      results.querySelectorAll('#pagemap [data-region]').forEach((el) => el.hidden = f !== 'all');
    }));
    results.querySelectorAll('[data-cf]').forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll('[data-cf]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      results.querySelectorAll('#allChecks .check').forEach((el) => el.hidden = b.dataset.cf !== 'all' && el.dataset.status !== b.dataset.cf);
    }));
    const copy = $('#copyMd');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(report.llm.markdown); copy.textContent = 'Copied ✓'; } catch { copy.textContent = 'Copy failed'; }
      setTimeout(() => copy.textContent = 'Copy Markdown', 1800);
    });
  }

  // Deep link: /?url=example.com
  const qp = new URLSearchParams(location.search).get('url');
  if (qp) { urlInput.value = qp; form.requestSubmit(); }
})();
