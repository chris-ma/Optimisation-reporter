'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHref = (u) => (/^https?:\/\//i.test(u || '') ? esc(u) : '#');

  const STATUS_LABEL = { pass: 'Working', warn: 'Needs work', fail: 'Not working', hidden: 'Not visible', info: 'Info' };
  const BLOCK_STATE = {
    pass: 'Visible to all crawlers',
    fail: 'Problem',
    hidden: 'Not read by crawlers',
    'js-only': 'JavaScript only, AI crawlers miss it',
    'hidden-ui': 'Hidden from visitors',
  };
  const ICONS = {
    map: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 21V9"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    ai: '<rect x="4" y="6" width="16" height="12" rx="3"/><path d="M9 11v2M15 11v2M12 3v3"/>',
    list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.5M4 12h.5M4 18h.5"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    todo: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12.5l2.5 2.5L16 9.5"/>',
  };
  const svg = (p, cls = '') => `<svg viewBox="0 0 24 24" class="${cls}" aria-hidden="true">${p}</svg>`;
  const sicon = (state, label) => `<span class="sicon s-${state}" role="img" aria-label="${esc(label || STATUS_LABEL[state] || state)}"></span>`;
  const areaChip = (a) => `<span class="chip area">${a === 'seo' ? 'Search' : 'AI'}</span>`;
  const ISSUE = ['fail', 'hidden', 'warn'];
  const IMPACT_WEIGHT = { high: 3, medium: 2, low: 1 };
  const STATUS_SCORE = { pass: 1, warn: 0.5, hidden: 0.25, fail: 0 };
  // Same ranking the server uses for "Fix first": impact weight x shortfall.
  const priority = (c) => IMPACT_WEIGHT[c.impact] * (1 - STATUS_SCORE[c.status]);
  const rankIssues = (checks) => checks.filter((c) => ISSUE.includes(c.status))
    .sort((a, b) => priority(b) - priority(a) || IMPACT_WEIGHT[b.impact] - IMPACT_WEIGHT[a.impact] || STATUS_SCORE[a.status] - STATUS_SCORE[b.status]);
  const n = (x) => Number(x || 0).toLocaleString('en-AU');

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
      errorEl.textContent = `Could not analyse that page: ${err.message} Check the address and try again.`;
      errorEl.hidden = false;
    } finally {
      clearInterval(stepTimer);
      loading.hidden = true;
      goBtn.disabled = false;
    }
  });

  function animateSteps() {
    const items = [...document.querySelectorAll('#steps li')];
    items.forEach((li) => (li.className = ''));
    let i = 0;
    items[0].className = 'active';
    return setInterval(() => {
      if (i < items.length - 1) { items[i].className = 'done'; i++; items[i].className = 'active'; }
    }, 2200);
  }

  $('#newBtn').addEventListener('click', () => {
    results.hidden = true; hero.hidden = false; $('#topActions').hidden = true;
    history.replaceState(null, '', '/'); urlInput.focus(); window.scrollTo({ top: 0 });
  });
  $('#printBtn').addEventListener('click', () => window.print());
  window.addEventListener('beforeprint', () => document.querySelectorAll('details.check').forEach((d) => (d.open = true)));

  /* ---------- Report ---------- */
  function renderReport(r) {
    $('#topActions').hidden = false;
    results.innerHTML = `
      ${summaryCard(r)}
      ${bottomLine(r)}
      <nav class="tabs" role="tablist" aria-label="Report sections">
        ${tabBtn('map', 'Page as a whole', ICONS.map, null, true)}
        ${tabBtn('fix', 'Issues to fix', ICONS.todo, r.counts.all, false, true)}
        ${tabBtn('search', 'Search engines', ICONS.search, r.counts.seo)}
        ${tabBtn('ai', 'LLMs and AI answers', ICONS.ai, r.counts.aeo)}
        ${tabBtn('all', 'All checks', ICONS.list, r.counts.all)}
      </nav>
      <div class="panel" id="panel-map" role="tabpanel">${mapPanel(r)}</div>
      <div class="panel" id="panel-fix" role="tabpanel" hidden>${fixPanel(r)}</div>
      <div class="panel" id="panel-search" role="tabpanel" hidden>${searchPanel(r)}</div>
      <div class="panel" id="panel-ai" role="tabpanel" hidden>${aiPanel(r)}</div>
      <div class="panel" id="panel-all" role="tabpanel" hidden>${allPanel(r)}</div>`;
    results.hidden = false;
    wire();
    window.scrollTo({ top: 0 });
  }

  function tabBtn(id, label, icon, counts, selected = false, all = false) {
    const bad = counts ? counts.fail + counts.hidden + (all ? counts.warn : 0) : 0;
    const chip = counts ? `<span class="chip ${bad ? (all ? 's-warn' : 's-fail') : 's-pass'}">${bad ? (all ? bad : `${bad} issues`) : 'Clear'}</span>` : '';
    return `<button class="tab" role="tab" type="button" data-tab="${id}" aria-selected="${selected}">${svg(icon)}${label}${chip}</button>`;
  }

  const tone = (score) => (score >= 85 ? 'pass' : score >= 45 ? 'warn' : 'fail');

  function reading(label, score, grade, counts, lead = false, area = 'all') {
    const total = counts.pass + counts.warn + counts.fail + counts.hidden;
    const issues = counts.warn + counts.fail + counts.hidden;
    return `<div class="${lead ? 'lead-reading' : ''}">
      <span class="lbl">${label}</span>
      <span class="reading">${score}<small>/100</small></span>
      <span><span class="chip s-${grade.tone}">${esc(grade.label)}</span></span>
      <span class="reading-note">${counts.pass} of ${total} checks working</span>
      ${issues ? `<button class="issue-link" type="button" data-open-fix data-area="${area}">See ${issues} ${issues === 1 ? 'issue' : 'issues'}</button>` : ''}
    </div>`;
  }

  function summaryCard(r) {
    const c = r.counts.all, total = c.pass + c.warn + c.fail + c.hidden;
    const w = (x) => (total ? (x / total) * 100 : 0).toFixed(2) + '%';
    return `<section class="panels summary" aria-label="Summary">
      <div class="summary-head">
        <h2 class="summary-url">${esc(r.url)}</h2>
        <dl class="facts">
          <div><dt>Status</dt><dd>${r.fetch.status}</dd></div>
          <div><dt>Load</dt><dd>${(r.fetch.timeMs / 1000).toFixed(2)} s</dd></div>
          <div><dt>HTML</dt><dd>${(r.fetch.bytes / 1024).toFixed(0)} KB</dd></div>
          <div><dt>Checked</dt><dd>${esc(aest(r.requestedAt))}</dd></div>
        </dl>
      </div>
      <div class="readings">
        ${reading('Overall', r.scores.overall, r.grades.overall, c, true)}
        ${reading('Search engines', r.scores.seo, r.grades.seo, r.counts.seo, false, 'seo')}
        ${reading('LLMs and AI answers', r.scores.aeo, r.grades.aeo, r.counts.aeo, false, 'aeo')}
      </div>
      <div class="dist">
        <div class="dist-bar" role="img" aria-label="${c.pass} working, ${c.warn} need work, ${c.fail} not working, ${c.hidden} not visible">
          <span class="s-pass" style="width:${w(c.pass)}"></span><span class="s-warn" style="width:${w(c.warn)}"></span>
          <span class="s-fail" style="width:${w(c.fail)}"></span><span class="s-hidden" style="width:${w(c.hidden)}"></span>
        </div>
        <ul class="legend">
          <li>${sicon('pass')}<b>${c.pass}</b> working</li>
          ${legendIssue('warn', c.warn, 'need work')}
          ${legendIssue('fail', c.fail, 'not working')}
          ${legendIssue('hidden', c.hidden, 'not visible to crawlers')}
        </ul>
      </div>
    </section>`;
  }

  function legendIssue(status, count, label) {
    const inner = `${sicon(status)}<b>${count}</b> ${label}`;
    return count
      ? `<li><button class="legend-btn" type="button" data-open-fix data-status="${status}" aria-label="List the ${count} ${esc(label)} issues">${inner}</button></li>`
      : `<li>${inner}</li>`;
  }

  function bottomLine(r) {
    const s = r.summary;
    const [working, holding, fix] = s.pillars;
    const body = (pt) => `<span class="pt">${areaChip(pt.area)}<span>${esc(pt.title)}</span></span><span class="pd">${esc(pt.detail)}</span>`;
    const item = (pt, linked) => (linked && pt.id
      ? `<li><button class="pillar-link" type="button" data-open-fix data-id="${esc(pt.id)}">${body(pt)}</button></li>`
      : `<li>${body(pt)}</li>`);
    const list = (p, ordered, linked) => (p.points.length ? `<${ordered ? 'ol' : 'ul'}>${p.points.map((pt) => item(pt, linked)).join('')}</${ordered ? 'ol' : 'ul'}>` : '<p class="empty">Nothing to show.</p>');
    return `<section class="raised section">
      <h2>Bottom line</h2>
      <p class="answer">${esc(s.answer)}</p>
      <div class="panels pillars">
        <div class="pillar"><h3>${sicon('pass')}What is working</h3>${list(working)}</div>
        <div class="pillar"><h3>${sicon('fail')}What is holding it back</h3>${list(holding, false, true)}</div>
        <div class="pillar"><h3>${sicon('warn', 'Priority')}Fix first, in order</h3>${list(fix, true, true)}</div>
      </div>
      ${(holding.points.length || fix.points.length) ? `<button class="btn btn--primary see-all" type="button" data-open-fix>${svg(ICONS.todo)}See all ${r.counts.all.warn + r.counts.all.fail + r.counts.all.hidden} issues as a checklist</button>` : ''}
    </section>`;
  }

  /* ---------- Fix list ---------- */
  const doneKey = (r) => 'or-done:' + r.url;
  const loadDone = (r) => { try { return new Set(JSON.parse(localStorage.getItem(doneKey(r)) || '[]')); } catch { return new Set(); } };
  const saveDone = (r, set) => { try { localStorage.setItem(doneKey(r), JSON.stringify([...set])); } catch { /* private mode */ } };

  function fixPanel(r) {
    const issues = rankIssues(r.checks);
    if (!issues.length) return `<section class="raised section"><h2>Issues to fix</h2><p class="empty">No issues found. Every check is working.</p></section>`;
    const done = loadDone(r);
    const count = (k, v) => issues.filter((c) => c[k] === v).length;
    const sf = (key, label) => (count('status', key) ? `<button class="filter" type="button" data-ff="${key}" aria-pressed="false">${sicon(key)}${label}<span class="n">${count('status', key)}</span></button>` : '');
    const af = (key, label) => (count('area', key) ? `<button class="filter" type="button" data-fa="${key}" aria-pressed="false">${label}<span class="n">${count('area', key)}</span></button>` : '');
    return `<section class="raised section">
      <div class="fix-head">
        <div>
          <h2>Issues to fix</h2>
          <p class="section-sub">Every problem found, ranked by impact. Tick each one off as you fix it; ticks are saved in this browser for this URL.</p>
        </div>
        <div class="fix-actions">
          <button class="btn" type="button" id="copyFix">Copy checklist</button>
          <button class="btn" type="button" id="csvFix">Download CSV</button>
        </div>
      </div>
      <div class="fix-progress">
        <div class="meter-track" aria-hidden="true"><span id="fixBar"></span></div>
        <span class="measured" id="fixCount" aria-live="polite"></span>
      </div>
      <div class="fix-filters">
        <div class="filters" role="group" aria-label="Filter issues by status">
          <button class="filter" type="button" data-ff="all" aria-pressed="true">All issues<span class="n">${issues.length}</span></button>
          ${sf('fail', 'Not working')}${sf('hidden', 'Not visible')}${sf('warn', 'Needs work')}
        </div>
        <div class="filters" role="group" aria-label="Filter issues by area">
          <button class="filter" type="button" data-fa="all" aria-pressed="true">Search and AI</button>
          ${af('seo', 'Search engines')}${af('aeo', 'LLMs and AI')}
        </div>
        <label class="check-toggle"><input type="checkbox" id="hideDone"><span>Hide fixed</span></label>
      </div>
      <ol class="panels fix-list" id="fixList">${issues.map((c, i) => fixItem(c, i + 1, done.has(c.id))).join('')}</ol>
      <p class="empty" id="fixEmpty" hidden>No issues match these filters.</p>
    </section>`;
  }

  function fixItem(c, rank, isDone) {
    return `<li class="fix-item s-${c.status}${isDone ? ' is-done' : ''}" data-id="${esc(c.id)}" data-status="${c.status}" data-area="${c.area}" tabindex="-1">
      <label class="fix-tick"><input type="checkbox" ${isDone ? 'checked' : ''} aria-label="Mark fixed: ${esc(c.title)}"><span class="measured rank">${rank}</span></label>
      <div class="fix-main">
        <div class="fix-title">${sicon(c.status)}<span>${esc(c.title)}</span></div>
        <div class="fix-meta">${areaChip(c.area)}<span class="chip s-${c.status}">${STATUS_LABEL[c.status]}</span><span class="chip impact i-${c.impact}">${esc(c.impact.charAt(0).toUpperCase() + c.impact.slice(1))} impact</span></div>
        <p class="fix-found"><b>Found:</b> ${esc(c.found)}</p>
        ${c.fix ? `<p class="check-fix"><b>Fix:</b> ${esc(c.fix)}</p>` : ''}
        <details class="fix-why"><summary>Why it matters${svg(ICONS.chev, 'chev')}</summary>
          <p>${esc(c.why)}</p>
          <p class="check-src">Source: <a href="${safeHref(c.source?.url)}" target="_blank" rel="noopener">${esc(c.source?.label)}</a></p>
        </details>
      </div>
    </li>`;
  }

  function fixState() {
    const ff = results.querySelector('[data-ff][aria-pressed="true"]')?.dataset.ff || 'all';
    const fa = results.querySelector('[data-fa][aria-pressed="true"]')?.dataset.fa || 'all';
    const hide = $('#hideDone')?.checked;
    let shown = 0;
    const items = [...results.querySelectorAll('#fixList .fix-item')];
    items.forEach((el) => {
      const ok = (ff === 'all' || el.dataset.status === ff) && (fa === 'all' || el.dataset.area === fa) && !(hide && el.classList.contains('is-done'));
      el.hidden = !ok; if (ok) shown++;
    });
    const empty = $('#fixEmpty'); if (empty) empty.hidden = shown > 0;
    const done = items.filter((el) => el.classList.contains('is-done')).length;
    const cnt = $('#fixCount'), bar = $('#fixBar');
    if (cnt) cnt.textContent = `${done} of ${items.length} fixed`;
    if (bar) bar.style.width = (items.length ? (done / items.length) * 100 : 0) + '%';
  }

  function openFixList({ status = 'all', area = 'all', id = null } = {}) {
    selectTab('fix');
    const press = (attr, val) => results.querySelectorAll(`[${attr}]`).forEach((x) => x.setAttribute('aria-pressed', x.getAttribute(attr) === val));
    press('data-ff', results.querySelector(`[data-ff="${status}"]`) ? status : 'all');
    press('data-fa', results.querySelector(`[data-fa="${area}"]`) ? area : 'all');
    if (id) { const hd = $('#hideDone'); if (hd) hd.checked = false; }
    fixState();
    const target = id ? results.querySelector(`#fixList .fix-item[data-id="${CSS.escape(id)}"]`) : $('#panel-fix');
    if (!target) return;
    const top = target.getBoundingClientRect().top + window.scrollY - (id ? 140 : 120);
    window.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (id) {
      target.focus({ preventScroll: true });
      target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
    }
  }

  function issueRows() {
    return [...results.querySelectorAll('#fixList .fix-item')].map((el, i) => {
      const c = report.checks.find((x) => x.id === el.dataset.id);
      return { rank: i + 1, done: el.classList.contains('is-done'), c };
    });
  }
  function checklistText() {
    const area = (a) => (a === 'seo' ? 'Search' : 'AI');
    return `# Issues to fix: ${report.url}\nChecked ${aest(report.requestedAt)}\n\n` + issueRows().map(({ rank, done, c }) =>
      `- [${done ? 'x' : ' '}] ${rank}. **${c.title}** (${area(c.area)}, ${STATUS_LABEL[c.status].toLowerCase()}, ${c.impact} impact)\n  - Found: ${c.found}\n  - Fix: ${c.fix || ''}\n  - Source: ${c.source?.url || ''}`).join('\n');
  }
  function checklistCsv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Rank', 'Fixed', 'Status', 'Area', 'Impact', 'Issue', 'Found', 'Fix', 'Why it matters', 'Source'];
    const rows = issueRows().map(({ rank, done, c }) => [rank, done ? 'yes' : 'no', STATUS_LABEL[c.status], c.area === 'seo' ? 'Search' : 'AI', c.impact, c.title, c.found, c.fix, c.why, c.source?.url]);
    return [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
  }

  /* ---------- Page map ---------- */
  function mapPanel(r) {
    const blocks = r.pageMap;
    const counts = blocks.reduce((o, b) => ((o[b.state] = (o[b.state] || 0) + 1), o), {});
    const regionName = { body: 'Page body', main: 'Main content', nav: 'Navigation', header: 'Header', footer: 'Footer', aside: 'Sidebar', article: 'Article' };
    let lastRegion = null;
    const rows = blocks.map((b) => {
      const sep = b.region !== lastRegion ? `<div class="map-region" data-region>${esc(regionName[b.region] || b.region)}</div>` : '';
      lastRegion = b.region;
      const label = b.tag === 'img' ? (b.text ? `Image: “${esc(b.text)}”` : b.decorative ? '<em>Decorative image (alt="")</em>' : '<em>Image with no alt text</em>')
        : b.tag === 'ul' || b.tag === 'ol' || b.tag === 'dl' ? `List of ${b.items}: ${esc(b.text)}`
        : b.tag === 'nav' ? `${b.items} links: ${esc(b.text)}`
        : b.tag === 'table' ? `Table, ${b.rows} rows: ${esc(b.text)}`
        : esc(b.text) || '<em>(empty)</em>';
      const note = b.state === 'pass' ? '' : `<span class="map-note">${esc(b.state === 'fail' || b.state === 'hidden' ? shortIssue(b) : BLOCK_STATE[b.state])}</span>`;
      return `${sep}<div class="map-row s-${b.state}" data-state="${b.state}" ${b.level ? `data-level="${b.level}"` : ''} title="${esc(b.issue || BLOCK_STATE[b.state] || '')}">
        ${sicon(b.state === 'js-only' ? 'hidden' : b.state === 'hidden-ui' ? 'info' : b.state, BLOCK_STATE[b.state])}
        <span class="map-tag">${esc(b.tag)}</span><span class="map-txt">${label}</span>${note}</div>`;
    }).join('');

    const filterBtn = (key, label, icon) => (counts[key] ? `<button class="filter" type="button" data-filter="${key}" aria-pressed="false">${sicon(icon)}${label}<span class="n">${counts[key]}</span></button>` : '');
    const L = r.llm;
    const vis = L.renderedWords ? Math.min(100, Math.round((L.rawWords / L.renderedWords) * 100)) : null;
    const unread = (counts['js-only'] || 0) + (counts.hidden || 0);
    return `<section class="raised section">
      <h2>Your page as a whole</h2>
      <p class="section-sub">Every content block in page order, marked by whether crawlers can use it. ${L.rendering.ran ? 'Built from the rendered page and compared with the raw HTML that AI crawlers receive.' : 'Built from the raw HTML only.'}</p>
      <div class="map-wrap">
        <div>
          <div class="filters" role="group" aria-label="Filter blocks">
            <button class="filter" type="button" data-filter="all" aria-pressed="true">All blocks<span class="n">${blocks.length}</span></button>
            ${filterBtn('pass', 'Visible', 'pass')}${filterBtn('fail', 'Problem', 'fail')}${filterBtn('js-only', 'JavaScript only', 'hidden')}${filterBtn('hidden', 'Not read', 'hidden')}${filterBtn('hidden-ui', 'Hidden from visitors', 'info')}
          </div>
          <div class="panels pagemap" id="pagemap">${rows || '<p class="empty">No content blocks found in the HTML. AI crawlers would see an empty page.</p>'}</div>
        </div>
        <aside class="map-side">
          <div class="panels map-stats">
            <div><span class="reading">${counts.pass || 0}</span><span class="reading-note">blocks every crawler can read</span></div>
            <div><span class="reading t-fail">${counts.fail || 0}</span><span class="reading-note">blocks with a problem</span></div>
            <div><span class="reading">${unread}</span><span class="reading-note">blocks AI crawlers cannot read</span></div>
            <div><span class="reading">${vis === null ? 'n/a' : vis + '%'}</span><span class="reading-note">of text visible without JavaScript</span></div>
          </div>
          ${L.rendering.screenshot
            ? `<figure class="shot-wrap"><img class="shot" src="${L.rendering.screenshot}" alt="The page as rendered on a phone, first screen"><figcaption>Rendered on a phone, first screen</figcaption></figure>`
            : `<p class="well">${esc(L.rendering.error || 'JavaScript rendering was off for this run, so content added by JavaScript cannot be detected.')}</p>`}
          <ul class="key-stack">
            <li>${sicon('pass')}<span>Working: search engines and LLMs can read it.</span></li>
            <li>${sicon('fail')}<span>Not working: for example an image without alt text.</span></li>
            <li>${sicon('hidden')}<span>Not visible: needs JavaScript, or sits in an embed.</span></li>
            <li>${sicon('info')}<span>Hidden from visitors: tabs, menus, aria-hidden.</span></li>
          </ul>
        </aside>
      </div>
    </section>`;
  }
  function shortIssue(b) {
    if (b.tag === 'img') return 'No alt text';
    if (b.tag === 'iframe' || b.tag === 'video') return 'Embed, not read';
    return b.issue || BLOCK_STATE[b.state];
  }

  /* ---------- Search engines ---------- */
  function searchPanel(r) {
    const s = r.search;
    let host = ''; try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch {}
    const crumbs = (() => { try { const u = new URL(s.url); return [u.hostname, ...u.pathname.split('/').filter(Boolean)].join(' › '); } catch { return s.url; } })();
    const t = s.title ? (s.title.length > 60 ? s.title.slice(0, 58) + '…' : s.title) : null;
    const d = s.description ? (s.description.length > 158 ? s.description.slice(0, 155) + '…' : s.description) : null;
    const ogImg = s.og['og:image'];
    const hTone = (h, i, arr) => (!h.text ? 'fail' : i && h.level > arr[i - 1].level + 1 ? 'warn' : h.level === 1 && arr.filter((x) => x.level === 1).length > 1 ? 'warn' : 'pass');
    const fact = (label, value, st) => `<div><dt>${esc(label)}</dt><dd>${sicon(st)}${esc(value)}</dd></div>`;
    return `
      <div class="grid-2">
        <section class="raised section">
          <h2>Search result preview</h2>
          <p class="section-sub">How the listing is likely to appear. Search engines may rewrite titles and snippets.</p>
          <div class="serp">
            <div class="serp-site">
              <div class="serp-fav">${s.favicon && /^https?:/i.test(s.favicon) ? `<img src="${esc(s.favicon)}" alt="" onerror="this.remove()">` : ''}</div>
              <div><div class="serp-name">${esc(s.og['og:site_name'] || host)}</div><div class="serp-url">${esc(crumbs)}</div></div>
            </div>
            <div class="serp-title">${t ? esc(t) : '<span class="missing">No title tag. The search engine will write one.</span>'}</div>
            <div class="serp-desc">${d ? esc(d) : '<span class="missing">No meta description. A snippet will be taken from the page text.</span>'}</div>
          </div>
        </section>
        <section class="raised section">
          <h2>Link preview in social and chat</h2>
          <p class="section-sub">What appears when the link is shared, from the Open Graph tags.</p>
          <div class="social">
            <div class="social-img" style="${ogImg && /^https?:/i.test(ogImg) ? `background-image:url('${esc(ogImg).replace(/'/g, '%27')}')` : ''}">${ogImg ? '' : '<span class="t-fail">No og:image</span>'}</div>
            <div class="social-body">
              <div class="social-dom">${esc(host)}</div>
              <div class="social-t">${esc(s.og['og:title'] || s.title || '') || '<span class="t-fail">No og:title</span>'}</div>
              <div class="social-d">${esc(s.og['og:description'] || s.description || '') || '<span class="t-fail">No og:description</span>'}</div>
            </div>
          </div>
        </section>
      </div>
      <div class="grid-2">
        <section class="raised section">
          <h2>Heading outline</h2>
          <p class="section-sub">The structure crawlers use to split the page into topics. Amber skips a level or repeats the H1; red is empty.</p>
          <div class="outline">${s.headings.length ? s.headings.map((h, i, a) => { const st = hTone(h, i, a); return `<div style="padding-left:${(h.level - 1) * 16 + 8}px"><code>H${h.level}</code><span class="${st === 'pass' ? '' : 't-' + st}">${esc(h.text) || '(empty heading)'}</span></div>`; }).join('') : '<p class="empty t-fail">No headings found.</p>'}</div>
        </section>
        <section class="raised section">
          <h2>Crawl facts</h2>
          <p class="section-sub">What search engines read before ranking anything.</p>
          <dl class="panels facts-table">
            ${fact('Canonical', s.canonical ? 'Set' : 'Missing', s.canonical ? 'pass' : 'warn')}
            ${fact('Robots meta', s.robotsMeta || 'Default (index)', /noindex/i.test(s.robotsMeta || '') ? 'fail' : 'pass')}
            ${fact('robots.txt', s.robotsFound ? 'Found' : 'Missing', s.robotsFound ? 'pass' : 'warn')}
            ${fact('Sitemap', s.sitemap.ok ? 'Found' : 'Missing', s.sitemap.ok ? 'pass' : 'warn')}
            ${fact('Language', s.lang || 'Missing', s.lang ? 'pass' : 'warn')}
            ${fact('Links', `${s.links.internal} internal, ${s.links.external} external`, s.links.internal ? 'pass' : 'warn')}
            ${fact('Images with alt', `${s.images.total - s.images.missingAlt} of ${s.images.total}`, s.images.missingAlt ? 'warn' : 'pass')}
            ${fact('Schema types', s.schemaTypes.length ? String(s.schemaTypes.length) : 'None', s.schemaTypes.length ? 'pass' : 'warn')}
            ${fact('First response', (r.fetch.ttfbMs / 1000).toFixed(2) + ' s', r.fetch.ttfbMs <= 800 ? 'pass' : 'warn')}
          </dl>
          ${s.schemaTypes.length ? `<div class="schema-chips">${s.schemaTypes.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>` : ''}
        </section>
      </div>
      ${checksSection(r.checks.filter((c) => c.area === 'seo'), 'Search engine checks', 'Grouped by what search engines evaluate. Open any row for why it matters and how to fix it.')}`;
  }

  /* ---------- LLMs ---------- */
  function aiPanel(r) {
    const L = r.llm;
    const kinds = { 'ai-search': 'AI search', 'ai-user': 'User request', 'ai-training': 'Training', search: 'Search engine' };
    const live = Object.fromEntries(L.botFetch.map((b) => [b.name.toLowerCase(), b]));
    const vis = L.renderedWords ? Math.min(100, Math.round((L.rawWords / L.renderedWords) * 100)) : null;
    const vt = vis === null ? 'info' : vis >= 90 ? 'pass' : vis >= 60 ? 'warn' : 'hidden';
    const rows = L.crawlers.map((c) => {
      const f = live[c.token.toLowerCase()];
      const liveCell = f ? `<span class="chip ${f.status === 200 ? 's-pass' : 's-fail'}">${f.status || 'Error'}</span>` : '<span class="dim">Not tested</span>';
      return `<tr>
        <td class="name">${esc(c.token)}</td><td class="dim">${esc(c.owner)}</td><td class="dim">${esc(c.purpose)}</td><td>${kinds[c.kind] || esc(c.kind)}</td>
        <td class="measured">${esc(c.rule || 'No rule, allowed')}</td><td>${liveCell}</td>
        <td><span class="chip ${c.allowed ? 's-pass' : 's-fail'}">${c.allowed ? 'Allowed' : 'Blocked'}</span></td>
      </tr>`;
    }).join('');
    return `
      <section class="raised section">
        <h2>Can AI crawlers get in?</h2>
        <p class="section-sub">The robots.txt rule for each crawler, plus a live request with five of their user-agents to catch firewall or CDN blocks. llms.txt: <b class="${L.llmsTxt ? 't-pass' : 't-warn'}">${L.llmsTxt ? 'found' : 'not found'}</b>.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Crawler</th><th>Operator</th><th>Used for</th><th>Type</th><th>robots.txt rule</th><th>Live request</th><th>Access</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </section>
      <section class="raised section s-${vt}">
        <h2>How much of the page do AI crawlers see?</h2>
        <p class="section-sub">Google runs JavaScript. GPTBot, ClaudeBot and PerplexityBot read only the raw HTML.</p>
        ${vis === null
          ? `<p class="well">${n(L.rawWords)} words in the raw HTML. ${esc(L.rendering.error || 'Turn on “Render JavaScript” to compare with the rendered page.')}</p>`
          : `<div class="meter-row"><span class="reading">${vis}%</span><span class="muted">of the text is there without JavaScript</span></div>
             <div class="meter-track" role="img" aria-label="${vis}% visible without JavaScript"><div class="meter-fill" style="width:${vis}%"></div></div>
             <div class="meter-legend"><span><span class="measured">${n(L.rawWords)}</span> words in raw HTML, what AI crawlers get</span><span><span class="measured">${n(L.renderedWords)}</span> words after rendering, what Google gets</span></div>`}
      </section>
      ${llmView(r)}
      <section class="raised section">
        <div class="toolbar">
          <div><h2>What an LLM reads</h2><p class="section-sub">The raw HTML as Markdown, roughly what an AI fetcher hands the model, navigation and boilerplate included.</p></div>
          <button class="btn" id="copyMd" type="button">Copy Markdown</button>
        </div>
        <pre class="md" id="md" tabindex="0">${highlightMd(L.markdown)}${L.markdownTruncated ? '\n\n… (truncated)' : ''}</pre>
      </section>
      ${checksSection(r.checks.filter((c) => c.area === 'aeo'), 'LLM and AI answer checks', 'Access, machine readability, answer readiness and trust signals.')}`;
  }
  /* ---------- LLM reading view ---------- */
  const READERS = [
    { id: 'ai', label: 'Any AI crawler', note: 'Reads raw HTML, no JavaScript' },
    { id: 'OAI-SearchBot', label: 'ChatGPT search' },
    { id: 'ChatGPT-User', label: 'ChatGPT, on request' },
    { id: 'Claude-SearchBot', label: 'Claude search' },
    { id: 'Claude-User', label: 'Claude, on request' },
    { id: 'PerplexityBot', label: 'Perplexity' },
    { id: 'GPTBot', label: 'GPTBot (training)' },
    { id: 'ClaudeBot', label: 'ClaudeBot (training)' },
    { id: 'Googlebot', label: 'Googlebot', js: true, note: 'Runs JavaScript' },
  ];

  function readerAccess(r, id) {
    if (id === 'ai') return { blocked: false };
    const c = r.llm.crawlers.find((x) => x.token === id);
    if (c && !c.allowed) return { blocked: true, why: `robots.txt blocks ${id}${c.rule ? ` with “${c.rule}”` : ''}.` };
    const live = r.llm.botFetch.find((b) => b.name.toLowerCase() === id.toLowerCase());
    if (live && live.status !== 200) return { blocked: true, why: `The server answered ${id}'s user-agent with ${live.status ? 'HTTP ' + live.status : 'an error'}, so it never receives the page.` };
    return { blocked: false };
  }

  // How one block reads for one reader: ok (green), bad (red) or neutral.
  function blockVerdict(b, reader, access) {
    if (access.blocked) return { v: 'bad', why: 'Not reachable: this reader is blocked.' };
    if (b.state === 'js-only') return reader.js ? { v: 'ok' } : { v: 'bad', why: 'Added by JavaScript after load. AI crawlers read only the raw HTML, so they never see this.' };
    if (b.state === 'hidden-ui') return { v: 'neutral', why: 'Hidden from visitors but present in the HTML, so LLMs still read it.' };
    if (b.state === 'fail' || b.state === 'hidden') return { v: 'bad', why: b.issue || 'Not readable by crawlers.' };
    return { v: 'ok' };
  }

  function llmBlock(b, reader, access) {
    const { v, why } = blockVerdict(b, reader, access);
    const hl = (t) => `<span class="hl">${esc(t)}</span>`;
    const txt = b.full || b.text || '';
    let body;
    if (/^h\d$/.test(b.tag)) {
      const lvl = Math.min(6, Math.max(3, b.level + 2));
      body = `<h${lvl} class="lv-h lv-h${b.level}"><span class="lv-tag">H${b.level}</span>${txt ? hl(txt) : '<span class="hl">(empty heading)</span>'}</h${lvl}>`;
    } else if (b.tag === 'img') {
      body = `<p class="lv-ph">${hl(b.text ? `[Image: ${b.text}]` : b.decorative ? '[Decorative image, skipped]' : '[Image with no alt text. The LLM gets nothing here.]')}</p>`;
    } else if (b.tag === 'iframe' || b.tag === 'video') {
      body = `<p class="lv-ph">${hl(`[Embedded ${b.tag === 'video' ? 'video' : 'content'}${b.text ? `: ${b.text}` : ''}. Not read.]`)}</p>`;
    } else if (b.tag === 'nav') {
      body = `<p class="lv-ph">${hl(`[Navigation, ${b.items} links: ${b.text}${b.items > 8 ? ', …' : ''}]`)}</p>`;
    } else if (b.tag === 'form') {
      body = `<p class="lv-ph">${hl(`[Form: ${b.text}]`)}</p>`;
    } else if (b.tag === 'table') {
      const rows = b.list && b.list.length ? b.list : [b.text];
      body = `<div class="lv-table">${rows.map((row) => `<div>${hl(row)}</div>`).join('')}${b.rows > rows.length ? `<div class="lv-more">… ${b.rows - rows.length} more rows</div>` : ''}</div>`;
    } else if (b.tag === 'ul' || b.tag === 'ol' || b.tag === 'dl') {
      const items = b.list && b.list.length ? b.list : [b.text];
      const t = b.tag === 'ol' ? 'ol' : 'ul';
      body = `<${t} class="lv-list">${items.map((it) => `<li>${hl(it)}</li>`).join('')}${b.items > items.length ? `<li class="lv-more">… ${b.items - items.length} more</li>` : ''}</${t}>`;
    } else if (b.tag === 'blockquote') {
      body = `<blockquote class="lv-quote">${hl(txt)}</blockquote>`;
    } else if (b.tag === 'pre') {
      body = `<pre class="lv-pre">${hl(txt)}</pre>`;
    } else {
      body = `<p>${hl(txt)}</p>`;
    }
    const note = v === 'ok' || access.blocked ? '' : `<p class="lv-note">${sicon(v === 'bad' ? 'fail' : 'info')}<span>${esc(why)}</span></p>`;
    return `<div class="lv-block lv-${v}" data-v="${v}">${body}${note}</div>`;
  }

  function llmDoc(r, readerId) {
    const reader = READERS.find((x) => x.id === readerId) || READERS[0];
    const access = readerAccess(r, reader.id);
    const blocks = r.pageMap;
    const verdicts = blocks.map((b) => blockVerdict(b, reader, access).v);
    const wc = (b) => (b.full || b.text || '').split(/\s+/).filter(Boolean).length + (b.list ? b.list.join(' ').split(/\s+/).filter(Boolean).length : 0);
    const totalW = blocks.reduce((a, b) => a + wc(b), 0) || 1;
    const okW = blocks.reduce((a, b, i) => a + (verdicts[i] !== 'bad' ? wc(b) : 0), 0);
    const okN = verdicts.filter((v) => v !== 'bad').length, badN = verdicts.filter((v) => v === 'bad').length;
    const L = r.llm;
    const head = (label, val, missing) => `<div class="lv-block lv-${access.blocked || !val ? 'bad' : 'ok'}" data-v="${access.blocked || !val ? 'bad' : 'ok'}">
      <p class="lv-meta"><span class="lv-tag">${label}</span>${val ? `<span class="hl">${esc(val)}</span>` : `<span class="hl">${missing}</span>`}</p></div>`;
    return `
      ${access.blocked ? `<p class="lv-banner">${sicon('fail')}<span><b>${esc(reader.label)} cannot reach this page.</b> ${esc(access.why)} Everything below is unreachable for it.</span></p>` : ''}
      <div class="lv-stats">
        <span><b class="measured t-pass">${okN}</b> blocks readable</span>
        <span><b class="measured t-fail">${badN}</b> blocks unreadable or unreachable</span>
        <span><b class="measured">${Math.round((okW / totalW) * 100)}%</b> of the words reach ${esc(reader.id === 'ai' ? 'AI crawlers' : reader.label)}</span>
      </div>
      <article class="lv-doc" id="lvDoc">
        ${head('Title', L.title, 'No title tag')}
        ${head('Description', L.description, 'No meta description')}
        ${blocks.length ? blocks.map((b) => llmBlock(b, reader, access)).join('') : '<p class="empty">No readable content in the HTML. An LLM would get an empty page.</p>'}
      </article>`;
  }

  function llmView(r) {
    const L = r.llm;
    const btn = (rd, i) => {
      const a = readerAccess(r, rd.id);
      return `<button class="filter" type="button" data-reader="${esc(rd.id)}" aria-pressed="${i === 0}" title="${esc(rd.note || (a.blocked ? a.why : 'Allowed'))}">${sicon(a.blocked ? 'fail' : 'pass', a.blocked ? 'Blocked' : 'Allowed')}${esc(rd.label)}</button>`;
    };
    return `<section class="raised section">
      <div class="toolbar">
        <div>
          <h2>The page as an LLM reads it</h2>
          <p class="section-sub">${L.rendering.ran
            ? 'The rendered page, block by block. Green is text the LLM receives; red is text it cannot read or reach. Pick a crawler to see its view.'
            : 'Built from the raw HTML, because JavaScript rendering did not run here; content added by JavaScript cannot be checked. Green is text the LLM receives; red is text it cannot read or reach.'}</p>
        </div>
        <label class="check-toggle"><input type="checkbox" id="lvOnlyBad"><span>Show only red</span></label>
      </div>
      <div class="filters" role="group" aria-label="Choose which crawler's view to show">${READERS.map(btn).join('')}</div>
      <ul class="legend lv-legend">
        <li><span class="lv-swatch lv-ok"></span>The LLM receives this</li>
        <li><span class="lv-swatch lv-bad"></span>Cannot be read or reached</li>
        <li><span class="lv-swatch lv-neutral"></span>Hidden from visitors, still read</li>
      </ul>
      <div id="lvBody">${llmDoc(r, 'ai')}</div>
    </section>`;
  }

  function highlightMd(md) {
    return esc(md || '(No readable text in the raw HTML. AI crawlers see an empty page.)')
      .replace(/^(#{1,6} .*)$/gm, '<span class="h">$1</span>')
      .replace(/!\[⚠ image with no alt text\]/g, '<span class="noalt">![⚠ image with no alt text]</span>')
      .replace(/\[([^\]\n]{1,120})\]/g, '<span class="lnk">[$1]</span>');
  }

  /* ---------- Checks ---------- */
  function checkRow(c, withArea = false) {
    return `<details class="check s-${c.status}" data-status="${c.status}">
      <summary>
        ${sicon(c.status)}
        <div><div class="check-title">${withArea ? areaChip(c.area) : ''}<span>${esc(c.title)}</span></div><div class="check-found">${esc(c.found)}</div></div>
        <div class="check-side"><span class="chip s-${c.status}">${STATUS_LABEL[c.status] || c.status}</span>${svg(ICONS.chev, 'chev')}</div>
      </summary>
      <div class="check-body">
        <p><b>Why it matters.</b> ${esc(c.why)}</p>
        ${c.fix ? `<p class="check-fix"><b>Fix.</b> ${esc(c.fix)}</p>` : ''}
        <p class="check-src">Impact: ${esc(c.impact)}. Source: <a href="${safeHref(c.source?.url)}" target="_blank" rel="noopener">${esc(c.source?.label)}</a></p>
      </div>
    </details>`;
  }
  function checksSection(list, title, sub) {
    const cats = [...new Set(list.map((c) => c.category))];
    return `<section class="raised section">
      <h2>${esc(title)}</h2><p class="section-sub">${esc(sub)}</p>
      ${cats.map((cat) => {
        const items = list.filter((c) => c.category === cat);
        const ok = items.filter((c) => c.status === 'pass').length;
        return `<div class="cat"><div class="cat-head"><h3>${esc(cat)}</h3><span class="measured">${ok}/${items.length} working</span></div>
          <div class="panels checks">${items.map((c) => checkRow(c)).join('')}</div></div>`;
      }).join('')}
    </section>`;
  }
  function allPanel(r) {
    const order = { fail: 0, hidden: 1, warn: 2, pass: 3, info: 4 };
    const imp = { high: 0, medium: 1, low: 2 };
    const sorted = [...r.checks].sort((a, b) => order[a.status] - order[b.status] || imp[a.impact] - imp[b.impact]);
    const c = r.counts.all;
    const fb = (key, label) => `<button class="filter" type="button" data-cf="${key}" aria-pressed="false">${sicon(key)}${label}<span class="n">${c[key]}</span></button>`;
    return `<section class="raised section">
      <h2>Every check, worst first</h2>
      <p class="section-sub">Filter by status. Each row says what was found, why it matters, the fix and a source.</p>
      <div class="filters" role="group" aria-label="Filter checks">
        <button class="filter" type="button" data-cf="all" aria-pressed="true">All checks<span class="n">${r.checks.length}</span></button>
        ${fb('fail', 'Not working')}${fb('hidden', 'Not visible')}${fb('warn', 'Needs work')}${fb('pass', 'Working')}
      </div>
      <div class="panels checks" id="allChecks">${sorted.map((x) => checkRow(x, true)).join('')}</div>
    </section>`;
  }

  /* ---------- Interactions ---------- */
  function selectTab(id) {
    results.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', x.dataset.tab === id));
    results.querySelectorAll('.panel').forEach((p) => (p.hidden = p.id !== 'panel-' + id));
  }

  function wire() {
    results.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
    results.querySelectorAll('[data-open-fix]').forEach((b) => b.addEventListener('click', () =>
      openFixList({ status: b.dataset.status, area: b.dataset.area, id: b.dataset.id })));
    ['data-ff', 'data-fa'].forEach((attr) => results.querySelectorAll(`[${attr}]`).forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll(`[${attr}]`).forEach((x) => x.setAttribute('aria-pressed', x === b));
      fixState();
    })));
    const hd = $('#hideDone'); if (hd) hd.addEventListener('change', fixState);
    const list = $('#fixList');
    if (list) list.addEventListener('change', (e) => {
      const item = e.target.closest('.fix-item');
      if (!item || e.target.type !== 'checkbox') return;
      item.classList.toggle('is-done', e.target.checked);
      const done = loadDone(report);
      e.target.checked ? done.add(item.dataset.id) : done.delete(item.dataset.id);
      saveDone(report, done);
      fixState();
    });
    fixState();
    const flash = (btn, msg, label) => { btn.textContent = msg; setTimeout(() => (btn.textContent = label), 1800); };
    const cf = $('#copyFix');
    if (cf) cf.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(checklistText()); flash(cf, 'Copied', 'Copy checklist'); } catch { flash(cf, 'Copy failed', 'Copy checklist'); }
    });
    const csv = $('#csvFix');
    if (csv) csv.addEventListener('click', () => {
      const blob = new Blob(['\ufeff' + checklistCsv()], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'issues-' + new URL(report.url).hostname.replace(/[^a-z0-9.-]/gi, '') + '.csv';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    const lvBody = $('#lvBody'), lvOnly = $('#lvOnlyBad');
    const lvApply = () => { if (lvBody) lvBody.classList.toggle('only-bad', !!lvOnly?.checked); };
    results.querySelectorAll('[data-reader]').forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll('[data-reader]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      lvBody.innerHTML = llmDoc(report, b.dataset.reader);
      lvApply();
    }));
    if (lvOnly) lvOnly.addEventListener('change', lvApply);
    results.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      const f = b.dataset.filter;
      results.querySelectorAll('#pagemap .map-row').forEach((el) => (el.hidden = f !== 'all' && el.dataset.state !== f));
      results.querySelectorAll('#pagemap [data-region]').forEach((el) => (el.hidden = f !== 'all'));
    }));
    results.querySelectorAll('[data-cf]').forEach((b) => b.addEventListener('click', () => {
      results.querySelectorAll('[data-cf]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      results.querySelectorAll('#allChecks .check').forEach((el) => (el.hidden = b.dataset.cf !== 'all' && el.dataset.status !== b.dataset.cf));
    }));
    const copy = $('#copyMd');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(report.llm.markdown); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; }
      setTimeout(() => (copy.textContent = 'Copy Markdown'), 1800);
    });
  }

  // Deep link: /?url=example.com
  const qp = new URLSearchParams(location.search).get('url');
  if (qp) { urlInput.value = qp; form.requestSubmit(); }
})();
