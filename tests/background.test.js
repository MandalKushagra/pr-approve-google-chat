'use strict';

// Runs extension/background.js in a VM context with fake chrome.* and fetch APIs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT_DIR = path.join(__dirname, '..', 'extension');
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const TOKEN = `ghp_${'a'.repeat(36)}`;
const FROM_CHAT = { id: EXT_ID, url: 'https://chat.google.com/u/0/app/chat/AAAA', tab: { id: 1 } };
const FROM_SETTINGS = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/options.html` };
const PR_URL = 'https://github.com/delhivery/wms-dcs/pull/598';
const STATUS = { type: 'pr-status', url: PR_URL };
const PULL = 'GET /repos/delhivery/wms-dcs/pulls/598';
const REVIEWS = (page) => `GET /repos/delhivery/wms-dcs/pulls/598/reviews?per_page=100&page=${page}`;
const APPROVE = 'POST /repos/delhivery/wms-dcs/pulls/598/reviews';

function jsonResponse(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

// routes: { 'GET /path?query': [status, body, headers] | (url, init) => Response }
function router(routes) {
  return (url, init) => {
    const { pathname, search } = new URL(url);
    const key = `${init?.method || 'GET'} ${pathname}${search}`;
    if (!Object.hasOwn(routes, key)) return jsonResponse(500, { message: `no route for ${key}` });
    const route = routes[key];
    return typeof route === 'function' ? route(url, init) : jsonResponse(...route);
  };
}

const pull = (fields = {}) => [200, { number: 598, state: 'open', merged: false, user: { login: 'teammate' }, ...fields }];
const review = (login, state) => ({ user: { login }, state });
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

function loadWorker({ token, login, fetchImpl } = {}) {
  const store = {};
  if (token) store.githubToken = token;
  if (login) store.githubLogin = login;
  const calls = { fetch: [], openOptionsPage: 0, accessLevel: [] };
  let onMessage;

  const chrome = {
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      onMessage: { addListener: (fn) => { onMessage = fn; } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      openOptionsPage: async () => { calls.openOptionsPage++; },
    },
    storage: {
      local: {
        get: async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]]));
        },
        set: async (items) => { Object.assign(store, items); },
        remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; },
        setAccessLevel: async (options) => { calls.accessLevel.push(options); },
      },
    },
  };

  const context = vm.createContext({
    chrome,
    console,
    URL,
    Headers,
    Response,
    AbortSignal,
    fetch: async (url, init) => {
      calls.fetch.push({ url, init });
      if (!fetchImpl) throw new Error('unexpected fetch');
      return fetchImpl(url, init);
    },
  });
  context.globalThis = context;
  context.importScripts = (...files) => {
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(EXT_DIR, file), 'utf8'), context);
  };
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8'), context);

  const send = (message, sender = FROM_CHAT) =>
    new Promise((resolve) => {
      const async = onMessage(message, sender, resolve);
      if (!async) setImmediate(() => resolve(undefined));
    });
  return { send, calls, store };
}

test('hides storage from content scripts on start-up', () => {
  const { calls } = loadWorker();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.accessLevel)), [{ accessLevel: 'TRUSTED_CONTEXTS' }]);
});

// ---------- approve ----------

test('approves with a POST review request', async () => {
  const { send, calls } = loadWorker({
    token: TOKEN,
    fetchImpl: () => jsonResponse(200, { id: 1, state: 'APPROVED' }),
  });
  const reply = await send({ type: 'approve-pr', url: PR_URL });

  assert.deepEqual({ ...reply }, { ok: true });
  assert.equal(calls.fetch.length, 1);
  const { url, init } = calls.fetch[0];
  assert.equal(url, 'https://api.github.com/repos/delhivery/wms-dcs/pulls/598/reviews');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers.Accept, 'application/vnd.github+json');
  assert.equal(init.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(init.credentials, 'omit');
  assert.deepEqual(JSON.parse(init.body), { event: 'APPROVE' });
});

test('without a token, approving opens the settings instead of calling GitHub', async () => {
  const { send, calls } = loadWorker();
  const reply = await send({ type: 'approve-pr', url: PR_URL });
  assert.equal(reply.ok, false);
  assert.match(reply.message, /Add your GitHub token/);
  assert.equal(calls.openOptionsPage, 1);
  assert.equal(calls.fetch.length, 0);
});

test('re-validates the PR URL sent by the content script', async () => {
  const { send, calls } = loadWorker({ token: TOKEN, fetchImpl: () => jsonResponse(200, {}) });
  for (const type of ['approve-pr', 'pr-status']) {
    for (const url of ['https://github.com/delhivery/../pull/1', 'https://evil.example/a/b/pull/1', 42, undefined]) {
      const reply = await send({ type, url });
      assert.equal(reply.ok, false, `${type} ${url}`);
    }
  }
  assert.equal(calls.fetch.length, 0);
});

test("explains GitHub's refusals", async () => {
  const cases = [
    {
      response: () => jsonResponse(422, { message: 'Unprocessable Entity', errors: ['Can not approve your own pull request'] }),
      expect: /^Can not approve your own pull request$/,
    },
    { response: () => jsonResponse(401, { message: 'Bad credentials' }), expect: /expired or revoked/ },
    {
      response: () => jsonResponse(404, { message: 'Not Found' }),
      expect: /can't see delhivery\/wms-dcs\. Check that the token includes this repo and isn't still waiting for admin approval/,
    },
    {
      response: () => jsonResponse(403, { message: 'Resource not accessible by personal access token' }),
      expect: /Resource not accessible by personal access token.*Pull requests: Read and write/,
    },
    {
      response: () => jsonResponse(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }),
      expect: /rate limit/,
    },
    { response: () => jsonResponse(500, { message: 'Server Error' }), expect: /GitHub error 500: Server Error/ },
    { response: () => { throw new TypeError('Failed to fetch'); }, expect: /Could not reach GitHub/ },
  ];
  for (const { response, expect } of cases) {
    const { send } = loadWorker({ token: TOKEN, fetchImpl: response });
    const reply = await send({ type: 'approve-pr', url: PR_URL });
    assert.equal(reply.ok, false);
    assert.match(reply.message, expect);
  }
});

test('links to the SSO authorization page when the token is not SSO-authorized', async () => {
  const ssoUrl = 'https://github.com/orgs/delhivery/sso?authorization_request=XYZ';
  const { send } = loadWorker({
    token: TOKEN,
    fetchImpl: () => jsonResponse(403, { message: 'Resource protected by organization SAML enforcement.' }, {
      'x-github-sso': `required; url=${ssoUrl}`,
    }),
  });
  const reply = await send({ type: 'approve-pr', url: PR_URL });
  assert.equal(reply.ok, false);
  assert.match(reply.message, /single sign-on/);
  assert.equal(reply.link.href, ssoUrl);

  const { send: sendEvil } = loadWorker({
    token: TOKEN,
    fetchImpl: () => jsonResponse(403, {}, { 'x-github-sso': 'required; url=https://evil.example/sso' }),
  });
  assert.equal((await sendEvil({ type: 'approve-pr', url: PR_URL })).link, undefined);
});

// ---------- PR status ----------

test('status: merged and closed PRs get no tick, for good, without reading reviews', async () => {
  for (const [fields, reason] of [[{ state: 'closed', merged: true }, 'merged'], [{ state: 'closed' }, 'closed']]) {
    const { send, calls } = loadWorker({ token: TOKEN, login: 'kushagra', fetchImpl: router({ [PULL]: pull(fields) }) });
    assert.deepEqual({ ...(await send(STATUS)) }, { ok: true, show: false, reason, final: true });
    assert.equal(calls.fetch.length, 1);
  }
});

test('status: my own PRs get no tick', async () => {
  const { send } = loadWorker({ token: TOKEN, login: 'kushagra', fetchImpl: router({ [PULL]: pull({ user: { login: 'Kushagra' } }) }) });
  assert.deepEqual({ ...(await send(STATUS)) }, { ok: true, show: false, reason: 'own', final: true });
});

test('status: PRs I already approved get no tick, until that approval stops counting', async () => {
  const cases = [
    { reviews: [], show: true },
    { reviews: [review('someone', 'APPROVED')], show: true },
    { reviews: [review('kushagra', 'APPROVED')], show: false },
    { reviews: [review('Kushagra', 'APPROVED'), review('kushagra', 'COMMENTED')], show: false },
    { reviews: [review('kushagra', 'DISMISSED')], show: true },
    { reviews: [review('kushagra', 'APPROVED'), review('kushagra', 'CHANGES_REQUESTED')], show: true },
    { reviews: [review('kushagra', 'CHANGES_REQUESTED'), review('kushagra', 'APPROVED')], show: false },
    { reviews: [review('kushagra', 'PENDING')], show: true },
  ];
  for (const { reviews, show } of cases) {
    const { send } = loadWorker({ token: TOKEN, login: 'kushagra', fetchImpl: router({ [PULL]: pull(), [REVIEWS(1)]: [200, reviews] }) });
    const expected = show ? { ok: true, show: true } : { ok: true, show: false, reason: 'approved', final: false };
    assert.deepEqual({ ...(await send(STATUS)) }, expected, JSON.stringify(reviews));
  }
});

test('status: reads every page of reviews', async () => {
  const others = Array.from({ length: 100 }, () => review('someone', 'COMMENTED'));
  const { send, calls } = loadWorker({
    token: TOKEN,
    login: 'kushagra',
    fetchImpl: router({ [PULL]: pull(), [REVIEWS(1)]: [200, others], [REVIEWS(2)]: [200, [review('kushagra', 'APPROVED')]] }),
  });
  assert.equal((await send(STATUS)).show, false);
  assert.equal(calls.fetch.length, 3);
});

test('status: looks up my login once if the saved token has none (older version)', async () => {
  const { send, calls, store } = loadWorker({
    token: TOKEN,
    fetchImpl: router({
      'GET /user': [200, { login: 'kushagra' }],
      [PULL]: pull(),
      [REVIEWS(1)]: [200, [review('kushagra', 'APPROVED')]],
      'GET /repos/delhivery/wms-dcs/pulls/599': pull({ number: 599 }),
      'GET /repos/delhivery/wms-dcs/pulls/599/reviews?per_page=100&page=1': [200, []],
    }),
  });
  assert.equal((await send(STATUS)).show, false);
  assert.equal(store.githubLogin, 'kushagra');
  assert.equal((await send({ type: 'pr-status', url: 'https://github.com/delhivery/wms-dcs/pull/599' })).show, true);
  assert.equal(calls.fetch.filter((c) => c.url.endsWith('/user')).length, 1);
});

test('status: answers are cached and concurrent lookups for one PR are shared', async () => {
  const { send, calls } = loadWorker({ token: TOKEN, login: 'kushagra', fetchImpl: router({ [PULL]: pull(), [REVIEWS(1)]: [200, []] }) });
  const [a, b] = await Promise.all([send(STATUS), send(STATUS)]);
  assert.equal(a.show, true);
  assert.equal(b.show, true);
  assert.equal(calls.fetch.length, 2); // one PR lookup + one page of reviews, shared by both
  assert.equal((await send(STATUS)).show, true);
  assert.equal(calls.fetch.length, 2); // from the cache
});

test('status: approving from Chat updates the cached answer', async () => {
  const { send, calls } = loadWorker({
    token: TOKEN,
    login: 'kushagra',
    fetchImpl: router({ [PULL]: pull(), [REVIEWS(1)]: [200, []], [APPROVE]: [200, { state: 'APPROVED' }] }),
  });
  assert.equal((await send(STATUS)).show, true);
  assert.equal((await send({ type: 'approve-pr', url: PR_URL })).ok, true);
  assert.deepEqual({ ...(await send(STATUS)) }, { ok: true, show: false, reason: 'approved', final: false });
  assert.equal(calls.fetch.length, 3);
});

test('status: saving a new token forgets cached answers', async () => {
  const { send, calls } = loadWorker({
    token: TOKEN,
    login: 'kushagra',
    fetchImpl: router({ [PULL]: pull(), [REVIEWS(1)]: [200, []], 'GET /user': [200, { login: 'kushagra' }] }),
  });
  await send(STATUS);
  await send({ type: 'save-token', token: TOKEN }, FROM_SETTINGS);
  await send(STATUS);
  assert.equal(calls.fetch.filter((c) => c.url.endsWith('/pulls/598')).length, 2);
});

test('status: without a token it neither calls GitHub nor opens the settings', async () => {
  const { send, calls } = loadWorker();
  const reply = await send(STATUS);
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'no-token');
  assert.equal(calls.openOptionsPage, 0);
  assert.equal(calls.fetch.length, 0);
});

test('status: failures are explained and not cached', async () => {
  const { send, calls } = loadWorker({ token: TOKEN, login: 'kushagra', fetchImpl: router({ [PULL]: [404, { message: 'Not Found' }] }) });
  const reply = await send(STATUS);
  assert.equal(reply.ok, false);
  assert.match(reply.message, /can't see delhivery\/wms-dcs/);
  await send(STATUS);
  assert.equal(calls.fetch.length, 2);
});

test('never runs more than 4 GitHub requests at once, and a click goes first', async () => {
  const started = [];
  const finishers = [];
  let active = 0;
  let maxActive = 0;
  const { send } = loadWorker({
    token: TOKEN,
    login: 'kushagra',
    fetchImpl: (url, init) => {
      active++;
      maxActive = Math.max(maxActive, active);
      started.push(`${init.method} ${new URL(url).pathname}`);
      return new Promise((resolve) => finishers.push(() => {
        active--;
        resolve(init.method === 'POST' ? jsonResponse(200, {}) : jsonResponse(200, { state: 'closed', merged: true }));
      }));
    },
  });

  const statuses = [601, 602, 603, 604, 605, 606, 607, 608].map((n) =>
    send({ type: 'pr-status', url: `https://github.com/delhivery/wms-dcs/pull/${n}` }));
  await settle();
  assert.equal(started.length, 4);

  const approval = send({ type: 'approve-pr', url: 'https://github.com/delhivery/wms-dcs/pull/700' });
  await settle();
  assert.equal(started.length, 4);

  finishers.shift()();
  await settle();
  assert.equal(started[4], 'POST /repos/delhivery/wms-dcs/pulls/700/reviews');

  while (finishers.length) {
    finishers.shift()();
    await settle();
  }
  const replies = await Promise.all([...statuses, approval]);
  assert.ok(replies.every((r) => r.ok));
  assert.equal(started.length, 9);
  assert.equal(maxActive, 4);
});

// ---------- settings ----------

test('the Chat page cannot read, replace or remove the token', async () => {
  const { send, store, calls } = loadWorker({ token: TOKEN, fetchImpl: () => jsonResponse(200, { login: 'x' }) });
  for (const type of ['token-status', 'save-token', 'clear-token']) {
    const reply = await send({ type, token: `ghp_${'b'.repeat(36)}` }, FROM_CHAT);
    assert.deepEqual({ ...reply }, { ok: false, message: 'Not allowed from a web page.' }, type);
  }
  assert.equal(store.githubToken, TOKEN);
  assert.equal(calls.fetch.length, 0);
  assert.equal(await send({ type: 'get-token' }), undefined);
  assert.equal(await send({ type: 'toString' }), undefined);
});

test('saves a token (and its login) only after GitHub accepts it', async () => {
  let status = 401;
  const { send, store } = loadWorker({
    fetchImpl: () => jsonResponse(status, status === 200 ? { login: 'kushagra' } : { message: 'Bad credentials' }, {
      'x-oauth-scopes': 'repo, read:org',
    }),
  });

  assert.match((await send({ type: 'save-token', token: 'not a token' }, FROM_SETTINGS)).message, /does not look like/);
  assert.match((await send({ type: 'save-token', token: TOKEN }, FROM_SETTINGS)).message, /rejected this token/);
  assert.equal(store.githubToken, undefined);

  status = 200;
  const saved = await send({ type: 'save-token', token: `  ${TOKEN}\n` }, FROM_SETTINGS);
  assert.deepEqual({ ...saved }, { ok: true, login: 'kushagra' });
  assert.equal(store.githubToken, TOKEN);
  assert.equal(store.githubLogin, 'kushagra');

  const reply = await send({ type: 'token-status' }, FROM_SETTINGS);
  assert.deepEqual({ ...reply }, { hasToken: true, ok: true, login: 'kushagra' });

  assert.deepEqual({ ...(await send({ type: 'clear-token' }, FROM_SETTINGS)) }, { ok: true });
  assert.deepEqual({ ...store }, {});
  assert.deepEqual({ ...(await send({ type: 'token-status' }, FROM_SETTINGS)) }, { ok: true, hasToken: false });
});

test('warns when a classic token lacks the repo scope', async () => {
  const { send } = loadWorker({
    fetchImpl: () => jsonResponse(200, { login: 'kushagra' }, { 'x-oauth-scopes': 'public_repo, read:org' }),
  });
  const reply = await send({ type: 'save-token', token: TOKEN }, FROM_SETTINGS);
  assert.equal(reply.ok, true);
  assert.match(reply.warning, /no "repo" scope/);
});
