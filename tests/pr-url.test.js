'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePullRequestUrl } = require('../extension/pr-url.js');

const PR_598 = { owner: 'delhivery', repo: 'wms-dcs', number: 598, key: 'delhivery/wms-dcs#598' };

test('recognises pull request links', () => {
  for (const url of [
    'https://github.com/delhivery/wms-dcs/pull/598',
    'https://github.com/delhivery/wms-dcs/pull/598/',
    'https://github.com/delhivery/wms-dcs/pull/598/changes',
    'https://github.com/delhivery/wms-dcs/pull/598/files#diff-1234',
    'https://github.com/delhivery/wms-dcs/pull/598/commits/abc123',
    'https://github.com/delhivery/wms-dcs/pull/598?w=1',
    'http://github.com/delhivery/wms-dcs/pull/598',
    'https://www.github.com/delhivery/wms-dcs/pull/598',
    '  https://github.com/delhivery/wms-dcs/pull/598  ',
    'github.com/delhivery/wms-dcs/pull/598',
  ]) {
    assert.deepEqual(parsePullRequestUrl(url), PR_598, url);
  }
});

test('unwraps Google redirect links', () => {
  assert.deepEqual(
    parsePullRequestUrl('https://www.google.com/url?q=https://github.com/delhivery/wms-dcs/pull/598/changes&sa=D&source=chat'),
    PR_598,
  );
  assert.deepEqual(
    parsePullRequestUrl('https://www.google.com/url?q=https%3A%2F%2Fgithub.com%2Fdelhivery%2Fwms-dcs%2Fpull%2F598'),
    PR_598,
  );
});

test('keeps the original case but lowercases the key', () => {
  assert.deepEqual(parsePullRequestUrl('https://github.com/Delhivery/WMS.dcs_2/pull/7'), {
    owner: 'Delhivery',
    repo: 'WMS.dcs_2',
    number: 7,
    key: 'delhivery/wms.dcs_2#7',
  });
});

test('ignores everything that is not a pull request', () => {
  for (const value of [
    'https://github.com/delhivery/wms-dcs',
    'https://github.com/delhivery/wms-dcs/pulls',
    'https://github.com/delhivery/wms-dcs/issues/598',
    'https://github.com/delhivery/wms-dcs/pull/',
    'https://github.com/delhivery/wms-dcs/pull/abc',
    'https://github.com/delhivery/wms-dcs/pull/0',
    'https://github.com/delhivery/wms-dcs/pull/0598',
    'https://github.com/delhivery/wms-dcs/pull/12345678901',
    'https://github.com/delhivery/../pull/598',
    'https://github.com/-bad/wms-dcs/pull/598',
    'https://github.com:8443/delhivery/wms-dcs/pull/598',
    'https://user:pass@github.com/delhivery/wms-dcs/pull/598',
    'https://gist.github.com/delhivery/wms-dcs/pull/598',
    'https://github.com.evil.example/delhivery/wms-dcs/pull/598',
    'https://evil.example/url?q=https://github.com/delhivery/wms-dcs/pull/598',
    'https://evil.example/delhivery/wms-dcs/pull/598',
    'javascript:alert(1)//github.com/delhivery/wms-dcs/pull/598',
    'ftp://github.com/delhivery/wms-dcs/pull/598',
    'please review https://github.com/delhivery/wms-dcs/pull/598 thanks',
    '',
    '   ',
    null,
    undefined,
    42,
  ]) {
    assert.equal(parsePullRequestUrl(value), null, String(value));
  }
});
