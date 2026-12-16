'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRobots, isAllowed } = require('../src/robots');

test('specific group overrides wildcard', () => {
  const p = parseRobots('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /');
  assert.equal(isAllowed(p, 'GPTBot', '/page').allowed, false);
  assert.equal(isAllowed(p, 'ClaudeBot', '/page').allowed, true);
});

test('longest match wins and allow wins ties', () => {
  const p = parseRobots('User-agent: *\nDisallow: /blog\nAllow: /blog/public\nDisallow: /x$\nAllow: /tie\nDisallow: /tie');
  assert.equal(isAllowed(p, 'Googlebot', '/blog/secret').allowed, false);
  assert.equal(isAllowed(p, 'Googlebot', '/blog/public/post').allowed, true);
  assert.equal(isAllowed(p, 'Googlebot', '/x').allowed, false);
  assert.equal(isAllowed(p, 'Googlebot', '/xy').allowed, true);
  assert.equal(isAllowed(p, 'Googlebot', '/tie').allowed, true);
});

test('grouped user-agents share rules; empty disallow allows all', () => {
  const p = parseRobots('User-agent: a\nUser-agent: b\nDisallow: /private\n\nUser-agent: c\nDisallow:');
  assert.equal(isAllowed(p, 'b', '/private/1').allowed, false);
  assert.equal(isAllowed(p, 'c', '/private/1').allowed, true);
});
