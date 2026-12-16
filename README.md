# Optimisation Reporter

Paste a URL and see the page the way **search engines** and **LLMs / AI answer engines** see it, colour-coded:

| Colour | Meaning |
|---|---|
| 🟢 Green | Working |
| 🟠 Amber | Needs improvement |
| 🔴 Red | Not working |
| 🟣 Violet | Not visible to crawlers (JavaScript-only content, embeds, images without alt text) |

## What you get

- **Bottom line (Minto structure):** one-sentence verdict with SEO and AI scores, then *What is working*, *What is holding it back* and *Fix first*.
- **Page as a whole:** every content block in page order (nav, headings, paragraphs, lists, images, embeds), coloured by whether crawlers can use it. It also flags blocks that appear only after JavaScript runs, so AI crawlers miss them.
- **Search engines:** result-snippet preview, social/Open Graph preview, heading outline, crawl facts (canonical, robots, sitemap, schema) and 20+ checks.
- **LLMs & AI answers:** robots.txt access for 15 crawlers (GPTBot, OAI-SearchBot, ClaudeBot, Claude-SearchBot, PerplexityBot, Google-Extended…), live fetches with bot user-agents to catch CDN/firewall blocks, the share of text visible without JavaScript, the Markdown an LLM actually reads, and answer-readiness / trust checks.
- **All checks:** sorted worst-first and filterable. Each check shows what was found, why it matters, the fix and a cited source.
- **Save as PDF** via the print button. Deep links work: `/?url=example.com`.

## Run it

Requires Node.js 18.17+.

```bash
npm install
npm start            # http://localhost:3000
```

Optional, recommended: enable JavaScript rendering, which powers the "what Google sees vs. what AI crawlers see" comparison and the screenshot.

```bash
npm run setup:render
```

### Settings

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `ALLOW_PRIVATE` | off | Set to `1` to audit localhost / private-network sites (blocked by default as an SSRF guard) |
| `CHROMIUM_PATH` | — | Custom Chromium binary for rendering |
| `HTTPS_PROXY` | — | Respected for outbound requests |

## Tests

```bash
npm test
```

## Notes on accuracy

- Scores are weighted by impact (high 3, medium 2, low 1). They indicate priorities and do not guarantee rankings.
- Bot user-agent fetches come from your server. CDNs that verify bots by IP may block them even when real bots are allowed, so treat a block as a strong hint, not proof.
- `llms.txt` is a proposal that no major AI provider has confirmed using, so it is scored as low impact.
