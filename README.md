# PR Approve for Google Chat

Approve GitHub pull requests from Google Chat in one click.

This Chrome extension puts a small ✓ under PR links that teammates share in Google Chat, but only for
PRs that still need your approval. Clicking it submits an approving review on GitHub as you.

![Ticks under PR links in Google Chat](docs/screenshot.png)

**New here? Follow [ONBOARDING.md](ONBOARDING.md).** Setup takes about five minutes.

## Features

- **Works where Chat lives:** `chat.google.com`, Chat inside Gmail, and the Chat app (PWA).
- **Only shows up when it's useful:** no tick on merged or closed PRs, on your own PRs, or on PRs you've
  already approved. If your approval is dismissed or you later request changes, the tick comes back.
- **One click:** the tick spins while GitHub works, says "Approved", then disappears.
- **Clear errors:** when GitHub refuses, the reason appears next to the tick: no access to the repo, single
  sign-on not authorized, expired token, and so on. Clicking the tick retries.
- **Labelled:** each tick shows its PR number (`✓ #42`), so you can tell them apart when one message links
  several PRs.
- Understands `/pull/123`, `/pull/123/files`, `/pull/123/changes` and Google's `google.com/url?q=…` link
  wrapping. Ignores links you're still typing in the message box.

## Quick start

1. Clone this repo, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and
   choose the `extension/` folder.
2. Create a GitHub token with **Pull requests: Read and write** for the `delhivery` org. See
   [ONBOARDING.md](ONBOARDING.md#3-create-a-github-token) for the two token options.
3. Paste the token into the settings page that opens, click **Save**, then reload Google Chat.

## How it works

```
Google Chat page                       Extension service worker               GitHub API
────────────────                       ────────────────────────               ──────────
content.js finds a PR link  ──pr-status──▶  GET  /repos/{o}/{r}/pulls/{n}          ─▶ api.github.com
                                            GET  /repos/{o}/{r}/pulls/{n}/reviews
shows ✓ only if it needs you ◀──show?────
user clicks ✓               ──approve-pr─▶  POST /repos/{o}/{r}/pulls/{n}/reviews  ─▶ {"event":"APPROVE"}
"Approved", then ✓ removed  ◀──ok / reason─
```

| File | Role |
| --- | --- |
| `extension/manifest.json` | Manifest V3. Permissions: `storage`, plus host access to `api.github.com` only. |
| `extension/content.js`, `content.css` | Runs in Chat frames. Finds PR links, draws the tick, and sends clicks to the service worker. Never sees the token. |
| `extension/background.js` | Service worker. The only code that reads the token or calls GitHub. Caches answers and limits how many requests run at once. |
| `extension/pr-url.js` | Parses and validates PR URLs. Shared by the content script, the service worker and the tests. |
| `extension/options.html`, `options.js` | Settings page and toolbar popup. Saves the token after GitHub accepts it. |
| `tests/` | Unit tests (`node:test`, no dependencies). |

**GitHub API usage.** Checking a PR takes two calls when its link first appears. Open PRs are checked again
every 5 minutes. Merged, closed and your own PRs are checked once per page load. At most 4 requests run at
once, and a click goes ahead of the queue. GitHub allows 5,000 calls per hour per token, so normal use stays
far below the limit.

## Security and privacy

- The token is stored in `chrome.storage.local`, in this browser profile only. It is not synced.
- Storage is locked to trusted extension contexts, so scripts running in the Chat page can't read it. This was
  checked in Chrome.
- The token is only ever sent to `api.github.com`, without cookies. Messages that change the token are only
  accepted from the extension's own settings page.
- PR URLs coming from the page are re-validated in the service worker before any request is made.
- Only a real click or key press approves. A script on the page calling `.click()` on the tick is ignored.

## Limitations

- There's no confirmation step. One click approves.
- GitHub approves the PR's **latest commit** at the moment you click, even if commits were pushed after the
  link was shared.
- Before a token is saved, or while GitHub can't answer (for example, the token can't see the repo), every PR
  link gets a tick, because the extension can't check the PR. Clicking the tick explains what's wrong.
- Google can change Chat's page. The extension only relies on the links themselves, not on Chat's CSS class
  names, so most redesigns shouldn't affect it.
- Tested in Chrome. Brave and Edge use the same extension system.

## Development

```sh
npm test        # Node 20+, no dependencies
```

After changing anything under `extension/`:

1. Bump `version` in `extension/manifest.json` (and `package.json`). People can then confirm which version
   they're running on the extension's card in `chrome://extensions`.
2. Click the reload icon on that card, then reload Google Chat. Chrome only picks up changed files when the
   extension itself is reloaded, and an already-open Chat tab keeps running the old copy until it's reloaded.

To debug, use **Inspect views: service worker** on the extension's card to see the worker's console and its
GitHub requests. The content script logs to the Chat tab's console.
