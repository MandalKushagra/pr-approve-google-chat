// Recognises GitHub pull request links, including ones Google wraps in a
// https://www.google.com/url?q=... redirect.
// Loaded by the content script (before content.js), by the service worker via
// importScripts, and by the Node tests via require.
'use strict';

(() => {
  const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);
  const REDIRECT_HOSTS = new Set(['www.google.com', 'google.com']);
  const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
  const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
  const NUMBER_RE = /^[1-9][0-9]{0,9}$/;

  function toUrl(value) {
    if (typeof value !== 'string') return null;
    let text = value.trim();
    if (!text || text.length > 4096) return null;
    if (/^(?:www\.)?github\.com\//i.test(text)) text = `https://${text}`;
    try {
      return new URL(text);
    } catch {
      return null;
    }
  }

  // Returns { owner, repo, number, key } or null.
  function parsePullRequestUrl(value) {
    let url = toUrl(value);
    if (url && REDIRECT_HOSTS.has(url.hostname) && url.pathname === '/url') {
      url = toUrl(url.searchParams.get('q') || url.searchParams.get('url'));
    }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
    if (!GITHUB_HOSTS.has(url.hostname) || url.port || url.username || url.password) return null;

    // "/owner/repo/pull/123/anything-after"
    const [, owner = '', repo = '', kind, number = ''] = url.pathname.split('/');
    if (kind !== 'pull' || !OWNER_RE.test(owner) || !REPO_RE.test(repo) || !NUMBER_RE.test(number)) return null;
    if (repo === '.' || repo === '..') return null;

    return { owner, repo, number: Number(number), key: `${owner}/${repo}#${number}`.toLowerCase() };
  }

  if (typeof module === 'object' && module.exports) module.exports = { parsePullRequestUrl };
  else globalThis.parsePullRequestUrl = parsePullRequestUrl;
})();
