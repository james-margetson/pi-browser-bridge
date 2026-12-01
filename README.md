<p align="center"><img src="assets/banner.svg" alt="Pi Browser Bridge — your browser, your pi model" width="760"></p>

# Pi Browser Bridge

**Browser automation for pi. Your model. Your Chrome. No Claude account.**

An independent Chrome companion and authenticated local bridge for the [pi coding agent](https://github.com/earendil-works/pi-mono). Open websites, read pages, click controls, fill text fields, scroll and capture screenshots using the model you already configured in pi.

> **Experimental preview · desktop Chrome · manually installed companion.** Not affiliated with Anthropic or Google. No proprietary Claude extension code, account session, executable or cloud browser relay is included. This is not a feature-for-feature Claude clone or an independently audited security product. Read [SECURITY.md](SECURITY.md).

## Quick start

### 1. Install the pi package

Install directly from this GitHub repository:

```sh
pi install https://github.com/james-margetson/pi-browser-bridge
```

Or clone/download this repository, open a terminal in its root directory, and run `pi install .`.

Restart pi. For a temporary test without installation:

```sh
pi --no-extensions -e ./pi-extension/index.ts
```

Source and issues: [james-margetson/pi-browser-bridge](https://github.com/james-margetson/pi-browser-bridge). This project has not been published to npm or the Chrome Web Store. Its working npm name is not reserved. Keep only one loaded copy of the pi extension.

### 2. Load the Chrome companion

1. In pi, run **`/browser path`** to locate the companion directory.
2. Open **`chrome://extensions`** in the Chrome profile you want to control.
3. Enable **Developer mode**, click **Load unpacked**, and select **`companion/`**.
4. Pin **Pi Browser Companion** to the toolbar if desired.

**Select the folder containing `companion/manifest.json`, not the repository root, a ZIP file, or `dist/`.** Extract downloaded ZIPs first. Chrome will request broad site, scripting and debugger permissions. Use a dedicated profile without sensitive sessions.

### 3. Pair this browser

1. Run **`/browser pair`** in interactive pi.
2. Copy its private JSON from the editor. **Never paste it into chat, a GitHub issue, logs or a screenshot.** Close the editor after copying.
3. Open **Pi Browser Companion** in Chrome, paste that JSON into its pairing box, and click **Pair this browser**.
4. Run **`/browser test`** in pi. An empty list of owned tabs is normal immediately after pairing.

**Pi and Chrome must run on the same computer.** If pi runs on a remote desktop, the companion must run on that remote desktop too; this does not connect automatically to your laptop's Chrome. Pairing is explicit, session-scoped and limited to one browser client per invitation.

### 4. Browse

Ask pi:

> Open example.com, summarize its heading, and close the test tab when finished.

Or:

> Open Google News, summarize the visible headlines, and leave it open so I can see it.

Review approvals **inside pi**. New tabs appear in a visible **Pi Browser** group. Pi's selected model does the reasoning; the companion does not call a separate model service. Your chosen pi provider may still require its own account/API key and charge for usage.

## Requirements

- **Node.js 22+** and a current pi version supporting TypeScript extensions, `typebox` and `ctx.ui` dialogs.
- Desktop Chrome/Chromium with Manifest V3, tab groups and the debugger API; permission to install an unpacked extension.
- A pi model that can reliably call tools. Image input support is needed to reason over screenshots.
- Interactive pi, or an RPC host implementing pi's confirmation/editor UI. Print/JSON runs do not auto-approve actions.

A Claude account, Claude Code, Claude's extension and Anthropic browser services are **not required**. The websites you visit may require their own accounts.

## Approvals: what still asks?

| Operation | Approval behavior |
| --- | --- |
| Read page text, find elements, screenshot | Asks by default; can use an explicit exact-site read grant for the session |
| Navigate, click, type, keys, scroll | Asks for every model invocation, including same-site navigation |
| Page JavaScript | Disabled by default; requires human enablement and a separate approval per expression |
| Model tab creation/closure | Asks per invocation |
| `/browser cleanup` issued by the human | Shows all selected current-pairing tabs and asks once before closing that snapshot |

There is **no automatic navigation/full-browsing permission mode** in this release. A read grant does not authorize clicking, scrolling, form changes or page navigation. Form submission, purchases, deletion and account changes need the user's specific authorization.

### Reduce read prompts on a trusted site

Run this **yourself in pi** and confirm its permission dialog:

```text
/browser allow-read https://www.bbc.co.uk
```

This covers `browser_read`, `browser_find` and `browser_screenshot` on companion-owned tabs at that exact **top-level origin** for the paired pi session. It covers **all paths**, including signed-in/private pages. It does not include other subdomains, schemes or ports. Screenshots may include embedded third-party content. Use an origin only: no path, wildcard, query, fragment or credentials.

```text
/browser permissions
/browser revoke-read https://www.bbc.co.uk
/browser revoke-read all
```

Only you can add a grant; there is no model tool for granting one. The companion checks the actual document before returning data. Redirects to another origin do not inherit permission. Revocation cancels in-flight grant-backed reads but cannot erase content already returned to pi/model history.

Grants are held in memory and clear on pi reload/exit, stop, forget or re-pair. Headless calls remain blocked. These are application-level controls, not an operating-system sandbox.

## Tabs and cleanup

The model is instructed to:

- Create **one working tab per task**, then reuse its returned `tabId` rather than create a new tab for each URL.
- Open additional tabs only when requested, genuinely needed for comparison, or necessary to preserve an existing tab.
- Close unneeded task-created tabs before finishing, after approval. Preserve explicitly retained tabs and unsaved form work, and report tabs left open.
- Never close unrelated personal tabs or assume old-pairing tab IDs are valid.

These rules are actually supplied to pi through **`bridge/guidelines.mjs`**, not merely written in this README. Important tab rules also appear in the navigation/tab tool descriptions. [BROWSING.md](BROWSING.md) documents the complete operating policy. Model guidance is not a guarantee that a model will always follow it.

**Exiting pi or re-pairing does not automatically close Chrome tabs.** To review and close the current pairing's companion tabs yourself, run:

```text
/browser cleanup
```

The command previews up to 20 owned tabs, warns about unsaved work, and closes only the approved snapshot. It skips tabs changed at its post-confirmation check and stops on uncertain failures rather than retrying. It is not task-specific and never selects personal or earlier-pairing tabs. Old-pairing tabs can be closed manually in Chrome.

## Commands

| Command | Purpose |
| --- | --- |
| `/browser` or `/browser status` | Versions, connection and permission guidance |
| `/browser path` | Locate the unpacked companion folder |
| `/browser pair` | Revoke old pairing and show a private invitation |
| `/browser test` | Human-requested owned-tab connection check |
| `/browser cleanup` | Human-reviewed cleanup of current-pairing tabs |
| `/browser permissions` | List read-only site grants |
| `/browser allow-read ORIGIN` | Human-confirmed session read/find/screenshot permission |
| `/browser revoke-read [ORIGIN\|all]` | Revoke one/all read scopes; omitted argument means all |
| `/browser scripts` | Enable/disable JavaScript for this session; default off |
| `/browser forget` | Revoke pairing/grants without closing tabs |
| `/browser stop` | Stop bridge and invalidate credentials/grants |
| `/browser start` | Start again; pair again afterward |

## Tools

`browser` provides non-secret status. The ten action tools are:

| Tool | Purpose |
| --- | --- |
| `browser_tabs` | List/create/close current-pairing owned tabs |
| `browser_navigate` | Navigate an owned tab or create the task's first working tab |
| `browser_read` | Visible page text and interactive-element references |
| `browser_find` | Literal, case-insensitive DOM label/text matching |
| `browser_screenshot` | Specified owned tab's viewport as JPEG |
| `browser_click` | Visible element reference/selector or screenshot coordinates |
| `browser_type` | Text entry into a visible editable element |
| `browser_key` | Limited editing/navigation keys; no browser-wide shortcuts |
| `browser_scroll` | Viewport pixel deltas |
| `browser_eval` | Page expression execution; high risk, off by default |

References expire on navigation. Coordinate clicks require a recent screenshot. Page content is untrusted. Text output is limited to 50 KB / 2,000 lines; DOM reads additionally cap text at 30,000 characters and references at 200. Oversized result text is saved under `~/.pi/agent/browser-bridge/outputs/` and a path is returned.

## Architecture and privacy

```text
Your configured pi model
         |
pi extension + explicit approvals / exact-site read grants
         |
authenticated HTTP on a random 127.0.0.1 port
         |
Pi Browser Companion in the profile you paired
         |
Chrome tabs, scripting and debugger APIs
```

The bridge has a random bearer credential, exact Host/extension-Origin checks and single-client pairing. Credentials are held in bridge memory and Chrome extension session storage, not intentionally written to package files or returned to the model. The public companion key pins its extension ID; it is not a private signing key.

The companion does not use a cloud relay or telemetry service. Chrome still contacts websites normally, and pi may send page text/screenshots/tool arguments to **your configured model provider** and retain them in history. Loopback HTTP is **not encrypted** or protection from local malware/admins. Do not expose/forward the listener to another computer.

Read [SECURITY.md](SECURITY.md) before use. Do not put passwords/tokens into model tool arguments, which may be retained in transcripts. This is not equivalent to Claude's site-safety policy.

## Limits and troubleshooting

- Only companion-created tabs in their recorded group can be controlled. Moving a tab out of the group revokes companion access; a new pairing does not adopt old tabs.
- No AI-powered semantic find, cross-origin iframe traversal, closed-shadow-root extraction, file transfer automation, network capture, GIF recording or saved browser workflows in this preview.
- Competing DevTools/debugger sessions may block attachment. Close the competing debugger rather than disabling Chrome security.
- Timeouts/cancellation cannot reliably undo dispatched actions. They are never automatically replayed. Inspect state before retrying, especially forms or purchases.
- Windows/Chromium has been live-tested. macOS/Linux and every model/provider combination are not yet verified.

**Missing manifest:** select `companion/`, not `dist/` or the repository root. Extract ZIPs first.

**No visible page:** check the Chrome profile/window on the computer running pi, including any remote desktop, and look for the Pi Browser group.

**Not connected/expired pairing:** run `/browser pair`, paste the new invitation into Pi Browser Companion, and pair only the intended profile.

**Still seeing read prompts:** `/browser permissions` must show the exact origin. Navigations and other actions still ask by design. Grants expire after reloading/re-pairing.

**Upgrading or stale versions:** fully restart pi (not only `/reload`), reload the companion at `chrome://extensions`, then pair again. Native JavaScript modules can remain cached after a reload. `/browser status` shows host/companion versions; older companions cannot use scoped reads. Re-add your chosen read grants after pairing. Existing tabs are not adopted automatically.

## Development and verification

From the source checkout:

```sh
npm test
npm run check:source
npm run check:package
npm run smoke:pi
```

- Tests cover transport authentication, approval denial/revocation, scoped reads, tab ownership, cleanup safety, runtime guidance and source-export checks.
- `smoke:pi` uses the real pi loader and a **simulated** companion, never automatic approval against a user's real profile.
- `smoke:companion` uses a **fresh unsigned-in Chromium profile** and local fixture pages. It tests browser actions and scoped-read redirect rejection without a Claude helper/account.

Set `PI_TEST_CHROME` to an installed Chromium/Chrome for Testing executable supporting `--load-extension`, then run `npm run smoke:companion`. No browser is downloaded automatically. `PI_INSTALL_DIR` can point the loader smoke test at your pi installation.

The CI workflow runs tests and source/package checks on Windows, Linux and macOS; a configured workflow is not a claim that those hosted runs or real-browser tests have already passed.

## Share or publish

This repository contains **only this standalone project**. See [RELEASING.md](RELEASING.md) for reviewing/staging source, creating your GitHub repository and optional npm publishing. The package remains `private: true` to block accidental **npm** publication; this does not prevent GitHub sharing or pi local/Git installation.

Repository metadata points to [james-margetson/pi-browser-bridge](https://github.com/james-margetson/pi-browser-bridge), with [private vulnerability reporting](https://github.com/james-margetson/pi-browser-bridge/security/advisories/new) enabled. The project’s scripts never authenticate, commit, push or publish automatically; maintainers must deliberately review and publish releases.

## License

MIT for this project's original code and artwork. Chrome, pi and website content retain their own terms. No proprietary Claude extension, assets, executable, account data, copied system prompt, backups or research dumps are included.
