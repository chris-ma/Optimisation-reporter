'use strict';
// Optional JavaScript rendering with Playwright, used to compare what a
// JS-executing crawler (Googlebot) sees against what non-rendering AI crawlers see.

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* optional */ }

let browserPromise = null;

function available() { return !!chromium; }

async function getBrowser() {
  if (!browserPromise) {
    const opts = {};
    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
    if (proxy) opts.proxy = { server: proxy, bypass: process.env.NO_PROXY || '' };
    if (process.env.CHROMIUM_PATH) opts.executablePath = process.env.CHROMIUM_PATH;
    browserPromise = chromium.launch(opts).catch((e) => { browserPromise = null; throw e; });
  }
  return browserPromise;
}

async function renderPage(url, { timeoutMs = 25000 } = {}) {
  if (!chromium) return { available: false, reason: 'Playwright is not installed. Run "npm run setup:render" to enable JavaScript rendering.' };
  let context;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 (compatible; OptimisationReporter/1.0)',
      viewport: { width: 412, height: 915 },
      ignoreHTTPSErrors: false,
    });
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    try { await page.waitForLoadState('networkidle', { timeout: 8000 }); } catch { /* keep what we have */ }
    const html = await page.content();
    const screenshot = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: false });
    return { available: true, html, timeMs: Date.now() - started, screenshot: 'data:image/jpeg;base64,' + screenshot.toString('base64') };
  } catch (e) {
    return { available: true, error: e.message.split('\n')[0] };
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

async function close() {
  if (browserPromise) { const b = await browserPromise.catch(() => null); if (b) await b.close(); browserPromise = null; }
}

module.exports = { renderPage, available, close };
