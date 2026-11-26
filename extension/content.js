// Adds a small tick button under GitHub pull request links in Google Chat that
// still need your approval. Runs in every chat.google.com frame. It never sees
// the GitHub token: the service worker (background.js) checks each PR and
// submits the approval when the tick is clicked.
(() => {
  'use strict';

  // Custom tag names, so Chat's own CSS (e.g. ".x span") can't restyle them.
  const ROW_TAG = 'prq-row';
  const ITEM_TAG = 'prq-item';
  const MSG_TAG = 'prq-msg';
  const NUM_TAG = 'prq-num';
  const BTN_CLASS = 'prq-btn';
  const SCAN_INTERVAL_MS = 250;
  const RECHECK_MS = 5 * 60_000; // ask again about PRs that can still change
  const DONE_VISIBLE_MS = 2500; // "Approved" stays this long, then the tick goes away
  // Links inside the message composer (or any editable area) are skipped.
  const EDITABLE = '[contenteditable]:not([contenteditable="false"])';
  // Ancestors the row can be appended to so that it lands on its own line.
  const BLOCK_DISPLAYS = new Set(['block', 'flow-root', 'list-item', 'inline-block', 'table-cell']);
  const INLINE_DISPLAYS = new Set(['inline', 'contents']);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Stroke paths on a 24x24 grid (Feather / Lucide icons).
  const ICONS = {
    idle: ['M20 6 9 17 4 12'],
    busy: ['M21 12a9 9 0 1 1-6.22-8.56'],
    done: ['M20 6 9 17 4 12'],
    error: ['M23 4v6h-6', 'M20.49 15a9 9 0 1 1-2.12-9.36L23 10'],
  };
  const TITLES = {
    idle: (name) => `Approve ${name}`,
    busy: (name) => `Approving ${name}…`,
    done: (name) => `Approved ${name}`,
    error: (name) => `Retry approving ${name}`,
  };

  // PR key -> { visible: true | false | null (asking), recheckAt, pending }
  const statuses = new Map();
  const linkInfo = new WeakMap(); // <a> -> { href, pr, button }

  let timer = 0;
  const scheduleScan = () => {
    if (!timer) timer = setTimeout(() => { timer = 0; scan(); }, SCAN_INTERVAL_MS);
  };
  const observer = new MutationObserver(scheduleScan);

  function scan() {
    // After the extension is reloaded or updated, this copy of the script is orphaned.
    if (!chrome.runtime?.id) {
      observer.disconnect();
      return;
    }
    for (const link of document.querySelectorAll('a[href]')) {
      const info = infoFor(link);
      if (info.pr && visibility(info.pr) === true && !info.button?.isConnected) {
        info.button = ensureButton(link, info.pr);
      }
    }
  }

  function infoFor(link) {
    const href = link.href;
    let info = linkInfo.get(link);
    if (!info || info.href !== href) {
      const usable = !link.closest(EDITABLE) && !link.closest(ROW_TAG);
      // Fall back to the visible text in case Chat routes the href through a redirect.
      const pr = usable ? parsePullRequestUrl(href) || parsePullRequestUrl(link.textContent) : null;
      info = { href, pr, button: null };
      linkInfo.set(link, info);
    }
    return info;
  }

  // Should this PR get a tick? true / false, or null while GitHub is being asked.
  // Merged, closed, own and already-approved PRs get nothing.
  function visibility(pr) {
    let status = statuses.get(pr.key);
    if (status && (status.pending || Date.now() < status.recheckAt)) return status.visible;
    if (!status) {
      status = { visible: null, recheckAt: 0, pending: null };
      statuses.set(pr.key, status);
    }
    status.pending = askStatus(pr).then((reply) => {
      status.pending = null;
      // When GitHub can't say (no token, no access, offline) the tick is shown
      // anyway: clicking it explains what's wrong.
      status.visible = reply?.ok ? reply.show === true : true;
      status.recheckAt = reply?.ok && reply.final ? Infinity : Date.now() + RECHECK_MS;
      if (status.visible) scheduleScan();
      else removeButtons(pr.key);
    });
    return status.visible;
  }

  async function askStatus(pr) {
    try {
      return await chrome.runtime.sendMessage({ type: 'pr-status', url: prUrl(pr) });
    } catch {
      return null; // extension reloaded; scan() stops on its next run
    }
  }

  function buttonsFor(key) {
    return document.querySelectorAll(`.${BTN_CLASS}[data-prq-key="${CSS.escape(key)}"]`);
  }

  function removeButtons(key) {
    for (const button of buttonsFor(key)) {
      const row = button.closest(ROW_TAG);
      button.closest(ITEM_TAG)?.remove();
      if (row && !row.querySelector(ITEM_TAG)) row.remove();
    }
  }

  function ensureButton(link, pr) {
    const row = rowFor(link);
    const existing = row.querySelector(`.${BTN_CLASS}[data-prq-key="${CSS.escape(pr.key)}"]`);
    if (existing) return existing;
    const item = makeItem(pr);
    row.append(item);
    return item.firstElementChild;
  }

  // The row goes at the bottom of the text block holding the link, so it sits
  // under the message instead of splitting a sentence that continues after the link.
  function rowFor(link) {
    const block = textBlockOf(link);
    if (block) {
      let row = block.querySelector(`:scope > ${ROW_TAG}`);
      if (!row) {
        row = document.createElement(ROW_TAG);
        block.append(row);
      }
      return row;
    }
    let row = link.nextElementSibling;
    if (row?.localName !== ROW_TAG) {
      row = document.createElement(ROW_TAG);
      link.after(row);
    }
    return row;
  }

  function textBlockOf(link) {
    let el = link.parentElement;
    for (let depth = 0; el && depth < 6; depth++, el = el.parentElement) {
      const display = getComputedStyle(el).display;
      if (BLOCK_DISPLAYS.has(display)) return el;
      if (!INLINE_DISPLAYS.has(display)) return null; // flex/grid: don't append into a layout container
    }
    return null;
  }

  function makeItem(pr) {
    const item = document.createElement(ITEM_TAG);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = BTN_CLASS;
    button.dataset.prqKey = pr.key;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation(); // keep Chat's own click handlers out of it
      // Only a real click or key press approves; a page script calling .click() does not.
      if (event.isTrusted) approve(button, pr);
    });
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });

    const msg = document.createElement(MSG_TAG);
    msg.setAttribute('aria-live', 'polite');

    item.append(button, msg);
    setState(button, 'idle', pr);
    return item;
  }

  function icon(state) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const d of ICONS[state]) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function setState(button, state, pr, result) {
    const name = `${pr.owner}/${pr.repo}#${pr.number}`;
    button.dataset.state = state;
    button.title = TITLES[state](name);
    button.setAttribute('aria-label', TITLES[state](name));
    button.disabled = state === 'busy' || state === 'done';
    // The number only shows when one message links several PRs (see content.css).
    const num = document.createElement(NUM_TAG);
    num.textContent = `#${pr.number}`;
    button.replaceChildren(icon(state), num);

    const msg = button.nextElementSibling;
    msg.replaceChildren();
    msg.dataset.kind = state;
    if (state === 'done') msg.append('Approved');
    if (state !== 'error') return;
    msg.append(String(result?.message || 'Approval failed.'));
    const href = result?.link?.href;
    if (typeof href === 'string' && href.startsWith('https://github.com/')) {
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = String(result.link.text || 'Open on GitHub');
      a.addEventListener('click', (event) => event.stopPropagation());
      msg.append(' ', a);
    }
  }

  async function approve(button, pr) {
    if (button.dataset.state === 'busy' || button.dataset.state === 'done') return;
    setState(button, 'busy', pr);
    const result = await requestApproval(pr);
    if (!result.ok) {
      setState(button, 'error', pr, result);
      return;
    }
    // Approved PRs get no tick: confirm briefly, then remove every tick for this PR.
    statuses.set(pr.key, { visible: false, recheckAt: Date.now() + RECHECK_MS, pending: null });
    for (const b of buttonsFor(pr.key)) {
      setState(b, 'done', pr);
      b.closest(ITEM_TAG).dataset.done = '';
    }
    setTimeout(() => removeButtons(pr.key), DONE_VISIBLE_MS);
  }

  async function requestApproval(pr) {
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'approve-pr', url: prUrl(pr) });
      return reply && typeof reply === 'object' ? reply : { ok: false, message: 'No reply from the extension. Try again.' };
    } catch {
      return { ok: false, message: 'The extension was reloaded. Refresh this page, then try again.' };
    }
  }

  function prUrl(pr) {
    return `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}`;
  }

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['href'],
  });
  scan();
})();
