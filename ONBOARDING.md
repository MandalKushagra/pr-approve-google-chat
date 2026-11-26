# Onboarding: PR Approve for Google Chat

You'll go from nothing to approving PRs from Google Chat in about five minutes. You need:

- Chrome, Brave or Edge on your work machine
- a GitHub account that is a member of the `delhivery` org
- access to the repos whose PRs you review

## 1. Get the code

```sh
git clone git@github.com:MandalKushagra/pr-approve-google-chat.git
```

You can also use **Code → Download ZIP** on GitHub and unzip it. Keep the folder where it is afterwards:
Chrome loads the extension from that folder every time it starts, so moving or deleting it breaks the
extension.

## 2. Load the extension

1. Open `chrome://extensions` (`brave://extensions` in Brave, `edge://extensions` in Edge).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the **`extension`** folder inside the repo. That's the folder with
   `manifest.json` in it, not the repo root.
4. A settings tab opens. Keep it open for step 4.

Optional: click the puzzle-piece icon in the toolbar and pin **PR Approve for Google Chat**. Clicking its
icon then opens the same settings page as a popup.

## 3. Create a GitHub token

The extension acts as you on GitHub, so it needs a token. There are two options.

### Option A: fine-grained token (recommended)

It can only read PRs and approve them, but a delhivery admin has to approve it first.

1. Open this link. It fills in the name, the owner and the permission for you:
   <https://github.com/settings/personal-access-tokens/new?name=PR+Approve+for+Google+Chat&target_name=delhivery&pull_requests=write>
2. Check that **Resource owner** is **delhivery**, not your own username. A token owned by your account can
   only see repos under your account, so it can't approve anything in delhivery repos.
3. **Repository access:** *All repositories*, or only the repos you review.
4. **Permissions:** *Pull requests: Read and write*, already set by the link. You don't need anything else.
5. **Expiration:** the default is 30 days. Choose a longer one if the org allows it. When the token expires
   you'll have to make a new one.
6. GitHub asks for a request message. You can paste this:

   > Personal Chrome extension that adds an Approve button under GitHub PR links shared in Google Chat, so I
   > can approve PRs I've reviewed without switching tabs. It needs only Pull requests: Read and write. The
   > token stays in my browser and is sent only to api.github.com.

7. Click **Generate token** and copy it. It starts with `github_pat_`.

Until an admin approves it, the token can only read public repos. You can see whether it's approved at
<https://github.com/settings/personal-access-tokens>. While it's pending, every PR link gets a tick, and
clicking one says the token can't see the repo. Either wait for the approval or use option B.

### Option B: classic token (works immediately)

No admin approval is needed, but this token has much broader access.

1. Open <https://github.com/settings/tokens/new?scopes=repo&description=PR%20Approve%20for%20Google%20Chat>.
   The `repo` scope is already ticked, and it's the only one you need.
2. Choose an expiration, click **Generate token**, and copy the token. It starts with `ghp_`.
3. Open <https://github.com/settings/tokens>, click **Configure SSO** next to the new token, and
   **Authorize** `delhivery`. If there's no **Configure SSO** button, skip this step.

The `repo` scope gives full access to every private repo you can reach, not just PRs. Treat the token like a
password. If you later get a fine-grained token approved, switch to it and delete the classic one.

## 4. Save the token in the extension

Paste the token into the settings tab (or the toolbar popup) and click **Save**.

You should see **"Saved. Connected to GitHub as @your-username."** This only proves that the token is valid.
Whether it can reach delhivery repos is checked in the next step.

## 5. Check that it works

1. Reload Google Chat with Ctrl+R.
2. Open a conversation that has a link to a PR that is **open**, **opened by someone else**, and **not yet
   approved by you**.
3. A green ✓ should appear under that message within a second. Don't click it unless you actually want to
   approve that PR.

No tick on merged or closed PRs, your own PRs, or PRs you've already approved is expected. If you can't see
a tick anywhere, see [Troubleshooting](#troubleshooting).

## Daily use

- **Click the ✓.** It spins, shows **Approved**, and disappears. There is no confirmation step, and GitHub
  approves the PR's latest commit at the moment you click.
- **Each tick shows its PR number** (`✓ #42`). One message with several PRs gets one tick per PR.
- **Red retry icon with a message:** GitHub refused. The message says why. Click the icon to try again.
- **Hover** over a tick to see exactly which PR it approves.

## Updating

```sh
cd pr-approve-google-chat
git pull
```

Then open `chrome://extensions`, click the reload icon on the extension's card, and reload Google Chat. Check
that the version on the card matches `version` in `extension/manifest.json`. Pulling the files alone isn't
enough, because Chrome keeps running the copy it loaded until you reload the extension.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| No ticks anywhere | The PRs in view don't need you (merged, closed, yours or already approved), or Chat wasn't reloaded after installing or updating | Reload Chat, then try a link to an open PR you haven't approved |
| A text button like "✓ Approve #598" or "✓ Approved #7" | An old version is still loaded | Reload the extension's card in `chrome://extensions`, then reload Chat |
| "Your token can't see delhivery/… Check that the token includes this repo and isn't still waiting for admin approval." | The fine-grained token is still pending, its repository access doesn't include this repo, or its owner isn't delhivery | Check the token at github.com/settings/personal-access-tokens. Wait for approval, recreate it with the right owner and repos, or use option B |
| "Your token isn't authorized for delhivery's single sign-on." | The classic token hasn't been authorized for delhivery's SSO | Click **Authorize it** next to the message, or use **Configure SSO** on github.com/settings/tokens |
| "GitHub rejected the token (expired or revoked)." | The token expired or was deleted | Create a new one and **Save** it |
| "Add your GitHub token first." | No token is saved | The settings page opens. Paste a token and click **Save** |
| "The extension was reloaded. Refresh this page, then try again." | The extension was reloaded while Chat was open | Reload Chat |
| "Can not approve your own pull request" | It's your PR. GitHub doesn't allow approving your own PR | Nothing to do. The tick is normally hidden on your PRs once the token works |
| "GitHub rate limit reached." | Too many GitHub API calls in the last hour | Wait a few minutes |
| **Developer mode** is greyed out | Your browser is managed by company policy | Ask IT |

To dig deeper, open `chrome://extensions` and click **Inspect views: service worker** on the extension's card.
The **Network** tab there shows every GitHub request and its response.

## Removing it

1. In the extension's settings, click **Remove saved token**.
2. Delete the token on GitHub: <https://github.com/settings/personal-access-tokens> (fine-grained) or
   <https://github.com/settings/tokens> (classic).
3. Remove the extension in `chrome://extensions`.

## Keep in mind

- Anyone with your token can approve PRs as you. Don't share it, and don't paste it anywhere except the
  extension's settings.
- The token stays in this browser profile only. It isn't synced to other devices, is hidden from the Chat
  page, and is only sent to `api.github.com`.
