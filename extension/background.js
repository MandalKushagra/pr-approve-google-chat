// Extension service worker. It is the only part of the extension that reads the
// GitHub token or calls the GitHub API. The content script in Google Chat sends
//   { type: 'pr-status', url }  -> { ok, show, reason?, final? }  should the tick be shown?
//   { type: 'approve-pr', url } -> { ok, message?, link? }        approve the PR
'use strict';

importScripts('pr-url.js'); // defines parsePullRequestUrl

const API = 'https://api.github.com';
const TOKEN_KEY = 'githubToken';
const LOGIN_KEY = 'githubLogin';
const TOKEN_RE = /^[A-Za-z0-9_]{20,255}$/; // ghp_..., github_pat_..., gho_...
const TIMEOUT_MS = 15000;
const MAX_PARALLEL = 4; // GitHub asks clients not to fire many requests at once
const REVIEW_PAGES = 10; // reads up to 1000 reviews per PR
// How long a PR's status is reused before asking GitHub again.
const STATUS_TTL_MS = { final: 60 * 60_000, other: 2 * 60_000 };
// Review states that set (or clear) a reviewer's verdict. COMMENTED ones don't.
const VERDICTS = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

// storage.local is readable from content scripts by default. Only this worker
// and the settings page need the token, so hide it from the Chat page's scripts.
function restrictStorage() {
  chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});
}
restrictStorage();
chrome.runtime.onStartup.addListener(restrictStorage);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// fromChat: whether a content script (running inside the Chat page) may send it.
const HANDLERS = {
  'pr-status': { fromChat: true, run: pullRequestStatus },
  'approve-pr': { fromChat: true, run: approvePullRequest },
  'token-status': { fromChat: false, run: tokenStatus },
  'save-token': { fromChat: false, run: saveToken },
  'clear-token': { fromChat: false, run: clearToken },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  const handler = typeof type === 'string' && Object.hasOwn(HANDLERS, type) ? HANDLERS[type] : null;
  if (!handler) return false;
  if (!handler.fromChat && !isExtensionPage(sender)) {
    sendResponse({ ok: false, message: 'Not allowed from a web page.' });
    return false;
  }
  handler.run(message).then(sendResponse, (error) => {
    console.error('[PR Approve]', error);
    sendResponse({ ok: false, message: `Unexpected error: ${error?.message || error}` });
  });
  return true; // the reply is sent asynchronously
});

function isExtensionPage(sender) {
  return (
    sender.id === chrome.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(chrome.runtime.getURL(''))
  );
}

// ---------- PR status: does this PR still need my approval? ----------

const statusCache = new Map(); // pr.key -> { result, expires }
const statusInFlight = new Map(); // pr.key -> Promise<result>
let cacheGeneration = 0; // bumped when the token changes, so stale lookups aren't cached

function forgetStatuses() {
  cacheGeneration++;
  statusCache.clear();
  statusInFlight.clear();
}

function rememberStatus(key, result) {
  const ttl = result.final ? STATUS_TTL_MS.final : STATUS_TTL_MS.other;
  statusCache.set(key, { result, expires: Date.now() + ttl });
}

const hidden = (reason, final) => ({ ok: true, show: false, reason, final });

async function pullRequestStatus({ url }) {
  const pr = parsePullRequestUrl(url);
  if (!pr) return { ok: false, message: 'That is not a GitHub pull request link.' };
  const auth = await readAuth();
  if (!auth) return { ok: false, code: 'no-token', message: 'No GitHub token saved yet.' };

  const cached = statusCache.get(pr.key);
  if (cached && cached.expires > Date.now()) return cached.result;
  let pending = statusInFlight.get(pr.key);
  if (!pending) {
    pending = lookUpStatus(pr, auth).finally(() => statusInFlight.delete(pr.key));
    statusInFlight.set(pr.key, pending);
  }
  return pending;
}

async function lookUpStatus(pr, auth) {
  const generation = cacheGeneration;
  const base = `/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
  let result;
  try {
    const pull = await githubOk(base, auth.token);
    if (pull?.merged) result = hidden('merged', true);
    else if (pull?.state !== 'open') result = hidden('closed', true);
    else {
      const me = await viewerLogin(auth);
      if (sameLogin(pull.user?.login, me)) result = hidden('own', true); // GitHub won't let you approve these
      else if (await approvedBy(base, auth.token, me)) result = hidden('approved', false);
      else result = { ok: true, show: true };
    }
  } catch (error) {
    if (error instanceof GitHubError) return { ok: false, ...explainFailure(error.res, pr) };
    throw error;
  }
  if (generation === cacheGeneration) rememberStatus(pr.key, result);
  return result;
}

// My approval stands if my latest verdict on the PR is APPROVED. A later
// "request changes", or a dismissal (e.g. after new commits), clears it.
async function approvedBy(base, token, me) {
  if (!me) return false;
  let verdict = null;
  for (let page = 1; page <= REVIEW_PAGES; page++) {
    const reviews = await githubOk(`${base}/reviews?per_page=100&page=${page}`, token);
    if (!Array.isArray(reviews)) break;
    for (const review of reviews) {
      if (sameLogin(review?.user?.login, me) && VERDICTS.has(review.state)) verdict = review.state;
    }
    if (reviews.length < 100) break;
  }
  return verdict === 'APPROVED';
}

function sameLogin(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a !== '' && a.toLowerCase() === b.toLowerCase();
}

// ---------- approve ----------

async function approvePullRequest({ url }) {
  const pr = parsePullRequestUrl(url);
  if (!pr) return { ok: false, message: 'That is not a GitHub pull request link.' };

  const auth = await readAuth();
  if (!auth) {
    chrome.runtime.openOptionsPage().catch(() => {});
    return { ok: false, code: 'no-token', message: 'Add your GitHub token first. The settings page has opened.' };
  }

  const res = await github(`/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`, auth.token, {
    method: 'POST',
    body: { event: 'APPROVE' }, // no commit_id: GitHub approves the PR's latest commit
    urgent: true, // a click goes ahead of queued status lookups
  });
  if (!res.ok) return { ok: false, ...explainFailure(res, pr) };
  rememberStatus(pr.key, hidden('approved', false));
  return { ok: true };
}

// ---------- token (settings page only) ----------

async function tokenStatus() {
  const auth = await readAuth();
  if (!auth) return { ok: true, hasToken: false };
  return { hasToken: true, ...(await checkToken(auth.token)) };
}

async function saveToken({ token }) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!TOKEN_RE.test(value)) {
    return { ok: false, message: 'That does not look like a GitHub token (they start with github_pat_ or ghp_).' };
  }
  const check = await checkToken(value);
  if (check.ok) {
    await chrome.storage.local.set({ [TOKEN_KEY]: value, [LOGIN_KEY]: check.login });
    forgetStatuses();
  }
  return check;
}

async function clearToken() {
  await chrome.storage.local.remove([TOKEN_KEY, LOGIN_KEY]);
  forgetStatuses();
  return { ok: true };
}

async function readAuth() {
  const stored = await chrome.storage.local.get([TOKEN_KEY, LOGIN_KEY]);
  const token = stored[TOKEN_KEY];
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  return { token, login: typeof stored[LOGIN_KEY] === 'string' ? stored[LOGIN_KEY] : '' };
}

// Tokens saved by older versions have no login stored next to them.
async function viewerLogin(auth) {
  if (!auth.login) {
    const user = await githubOk('/user', auth.token);
    auth.login = typeof user?.login === 'string' ? user.login : '';
    if (auth.login) await chrome.storage.local.set({ [LOGIN_KEY]: auth.login });
  }
  return auth.login;
}

async function checkToken(token) {
  const res = await github('/user', token);
  if (!res.ok) {
    const message = res.status === 401 ? 'GitHub rejected this token (wrong, expired or revoked).' : explainFailure(res).message;
    return { ok: false, message };
  }
  const result = { ok: true, login: String(res.data?.login ?? '') };
  // Classic tokens report their scopes; fine-grained tokens don't.
  const scopes = res.headers.get('x-oauth-scopes');
  if (token.startsWith('ghp_') && scopes !== null && !scopes.split(',').map((s) => s.trim()).includes('repo')) {
    result.warning = 'This classic token has no "repo" scope, so approving PRs in private repos will fail.';
  }
  return result;
}

// ---------- GitHub REST ----------

class GitHubError extends Error {
  constructor(res) {
    super(`GitHub responded ${res.status}`);
    this.res = res;
  }
}

async function githubOk(path, token, options) {
  const res = await github(path, token, options);
  if (!res.ok) throw new GitHubError(res);
  return res.data;
}

// At most MAX_PARALLEL requests run at once; the rest wait in line.
let activeRequests = 0;
const waitingRequests = [];

function withSlot(task, urgent) {
  return new Promise((resolve, reject) => {
    const run = () => {
      task().then(resolve, reject).finally(() => {
        const next = waitingRequests.shift();
        if (next) next(); // hand the slot straight to the next request
        else activeRequests--;
      });
    };
    if (activeRequests < MAX_PARALLEL) {
      activeRequests++;
      run();
    } else if (urgent) {
      waitingRequests.unshift(run);
    } else {
      waitingRequests.push(run);
    }
  });
}

function github(path, token, { method = 'GET', body, urgent = false } = {}) {
  return withSlot(() => request(path, token, method, body), urgent);
}

async function request(path, token, method, body) {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (body) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, data: null, headers: new Headers() };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // empty or non-JSON body
  }
  return { ok: res.ok, status: res.status, data, headers: res.headers };
}

// Turns a failed GitHub response into { message, link? } for the button.
function explainFailure({ status, data, headers }, pr) {
  const detail = detailOf(data);
  if (status === 0) return { message: 'Could not reach GitHub. Check your network or VPN.' };
  if (status === 401) {
    return { message: 'GitHub rejected the token (expired or revoked). Save a new one in the extension settings.' };
  }
  const sso = headers.get('x-github-sso');
  if (status === 403 && sso) {
    const href = safeGitHubUrl(/url=(\S+)/.exec(sso)?.[1]);
    return {
      message: `Your token isn't authorized for ${pr ? pr.owner : 'this org'}'s single sign-on.`,
      ...(href && { link: { href, text: 'Authorize it' } }),
    };
  }
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    return { message: 'GitHub rate limit reached. Try again in a minute.' };
  }
  if (status === 403) {
    return {
      message: `GitHub refused${detail ? ` (${detail})` : ''}. The token needs "Pull requests: Read and write" (fine-grained) or the "repo" scope (classic).`,
    };
  }
  if (status === 404) {
    return {
      message: `Your token can't see ${pr ? `${pr.owner}/${pr.repo}` : 'this repo'}. Check that the token includes this repo and isn't still waiting for admin approval.`,
    };
  }
  if (status === 422) return { message: detail || 'GitHub could not approve this PR.' };
  return { message: `GitHub error ${status}${detail ? `: ${detail}` : ''}.` };
}

// GitHub error bodies look like { message, errors: ["..."] | [{ message, code }] }.
function detailOf(data) {
  if (!data || typeof data !== 'object') return '';
  const errors = Array.isArray(data.errors)
    ? data.errors.map((e) => (typeof e === 'string' ? e : e?.message || e?.code || '')).filter(Boolean)
    : [];
  if (errors.length) return errors.join('; ');
  return typeof data.message === 'string' ? data.message : '';
}

function safeGitHubUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://github.com' ? url.href : undefined;
  } catch {
    return undefined;
  }
}
