'use strict';
// HTTP fetching: redirects are followed manually so the chain can be reported,
// and private/loopback addresses are refused unless ALLOW_PRIVATE=1 (basic SSRF guard).

const dns = require('node:dns').promises;
const net = require('node:net');
const { setGlobalDispatcher, EnvHttpProxyAgent } = require('undici');

// Respect corporate / sandbox proxies when they are configured.
if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY) {
  const emit = process.emitWarning;
  process.emitWarning = () => {};
  setGlobalDispatcher(new EnvHttpProxyAgent());
  process.emitWarning = emit;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 OptimisationReporter/1.0';

const MAX_BYTES = 5 * 1024 * 1024;

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') ||
    (v.startsWith('::ffff:') && isPrivateIp(v.slice(7)));
}

async function assertPublic(urlObj) {
  if (process.env.ALLOW_PRIVATE === '1') return;
  const host = urlObj.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Local addresses are not allowed. Set ALLOW_PRIVATE=1 to audit local sites.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP addresses are not allowed. Set ALLOW_PRIVATE=1 to audit them.');
    return;
  }
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (addrs.length && addrs.every((a) => isPrivateIp(a.address))) {
      throw new Error('That host resolves to a private address. Set ALLOW_PRIVATE=1 to audit it.');
    }
  } catch (e) {
    if (e.message.includes('private')) throw e;
    // DNS may be resolved by a proxy; let fetch report real failures.
  }
}

function normaliseUrl(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Enter a URL to analyse.');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('That does not look like a valid URL.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http and https URLs are supported.');
  return u;
}

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) { await reader.cancel(); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * Fetch a URL following redirects manually.
 * Returns { ok, status, finalUrl, chain, headers, body, bytes, timeMs, error }.
 */
async function fetchPage(url, { userAgent = BROWSER_UA, timeoutMs = 20000, maxRedirects = 10, method = 'GET' } = {}) {
  const chain = [];
  let current = typeof url === 'string' ? new URL(url) : url;
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (let i = 0; i <= maxRedirects; i++) {
      await assertPublic(current);
      const res = await fetch(current, {
        method,
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
          'accept-language': 'en-AU,en;q=0.9',
        },
      });
      const headers = Object.fromEntries(res.headers.entries());
      if (res.status >= 300 && res.status < 400 && headers.location) {
        chain.push({ url: current.href, status: res.status });
        try { await res.body?.cancel(); } catch {}
        current = new URL(headers.location, current);
        continue;
      }
      const ttfbMs = Date.now() - started;
      const body = method === 'HEAD' ? '' : await readCapped(res);
      return {
        ok: res.ok, status: res.status, finalUrl: current.href, chain, headers, body,
        bytes: Buffer.byteLength(body), timeMs: Date.now() - started, ttfbMs,
      };
    }
    return { ok: false, status: 0, finalUrl: current.href, chain, headers: {}, body: '', error: 'Too many redirects' };
  } catch (e) {
    const msg = e.name === 'AbortError' ? `Timed out after ${timeoutMs / 1000}s` : (e.cause?.message || e.message);
    return { ok: false, status: 0, finalUrl: current.href, chain, headers: {}, body: '', error: msg, timeMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchPage, normaliseUrl, assertPublic, BROWSER_UA };
