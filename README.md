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
| Read page text, find elements, screenshot | Asks by default; exact-site read or browsing grants can cover these for the session |
| Navigate an existing tab, scroll | Asks by default; an explicit browsing grant can cover these at granted origins |
| New tabs, clicks, typing, keys, other tab operations | Always ask per model invocation |
| Page JavaScript | Disabled by default; human enablement plus approval per expression |
| `/browser cleanup` issued by the human | Previews unkept current-pairing tabs and asks once before closing that snapshot |
| Exit cleanup | Off by default; human opt-in authorizes one conservative, best-effort cleanup when this pairing/session ends |

There is **no skip-all mode**. A read grant alone still does not authorize navigation or scrolling. Clicks, typing, keys and scripts never inherit either site grant. Form submission, purchases, deletion and account changes need the user's specific authorization.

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

Only you can add a grant; there is no model tool for granting one. The companion checks the actual document before returning data. Redirects to another origin do not inherit permission. Revocation cancels in-flight grant-backed calls but cannot undo dispatched effects or erase returned content.

### Also allow navigation and scrolling on a trusted site

Run this **yourself** and review the broader permission dialog:

```text
/browser allow-browse https://www.bbc.com
/browser permissions
/browser revoke-browse https://www.bbc.com
/browser revoke-browse all
```

Use the exact origin shown in your address bar. This covers **reads/find/screenshots, scrolling and navigation on existing companion-owned tabs**. Creating the task's first working tab still asks. Both the current/pending site and navigation destination must be granted; another site does not silently inherit permission. Kept, edited, filled/editor-bearing or unmonitored tabs require an individual navigation approval. Empty search forms do not by themselves block granted navigation.

This is **not a read-only or network sandbox**: URL requests and scroll handlers may cause site-side effects. A redirect may contact another origin; outside-origin text/images are withheld and the performed navigation is **not replayed**. Inspect the tab and approve/grant its new site separately. Granted scrolling runs a fixed scroll operation inside the origin-checked document; individually approved scrolling uses trusted wheel input.

Read and browsing grants are independent: revoking one does **not** revoke the other. Their read coverage combines, with at most 32 distinct origins total. Grants are memory-only and expire when the pi session ends (including reload/new/resume/fork), or on stop, forget or re-pair. Headless calls remain blocked. These are application-level controls, not an operating-system sandbox.

## Tabs and cleanup

The model is instructed to:

- Create **one working tab per task**, then reuse its returned `tabId` rather than create a new tab for each URL.
- Open additional tabs only when requested, genuinely needed for comparison, or necessary to preserve an existing tab.
- Close unneeded task-created tabs before finishing, after approval. Preserve explicitly retained tabs and unsaved form work, and report tabs left open.
- Never close unrelated personal tabs or assume old-pairing tab IDs are valid.

These rules are actually supplied to pi through **`bridge/guidelines.mjs`**, not merely written in this README. Important tab rules also appear in the navigation/tab tool descriptions. [BROWSING.md](BROWSING.md) documents the complete operating policy. Model guidance is not a guarantee that a model will always follow it.

**By default, exiting pi or re-pairing leaves tabs open.** For optional safe cleanup, run and confirm:

```text
/browser auto-close on
/browser keep 123
/browser auto-close off
```

Replace `123` with an owned tab ID. The opt-in is **for this pairing/session only**, not a permanent setting. On graceful session teardown (exit, reload, new/resume/fork), stop, forget or re-pair, it attempts to close only current-owned, unkept, checked-clean tabs. It skips detected interactions, forms/editors, loading/unmonitored pages, changed documents and uncertain state. Up to 20 tabs are considered within a short deadline. More tabs may remain open; cleanup is never replayed after a timeout.

**No cleanup guarantee after crashes, force-kills or disconnection. Unsaved-state detection is conservative, not infallible**, especially for custom widgets or last-moment edits. Protect important tabs explicitly: `browser_navigate` supports `keepOpen: true`, `browser_tabs` supports `action: keep`, and `/browser keep TABID` marks an owned tab directly. List results show `kept: true`. `/browser release TABID` asks before removing that protection; `keepOpen: false` never removes it.

For a human-reviewed cleanup instead:

```text
/browser cleanup
```

This previews up to 20 **unkept** owned tabs, warns that closing can lose unsaved work, and closes only the approved snapshot. It skips changed/newly kept tabs and stops on uncertain failures. Unlike conservative exit cleanup, your explicit confirmation can authorize closing form-bearing/edited tabs. Neither cleanup adopts personal or earlier-pairing tabs; close those manually in Chrome.

## Commands

| Command | Purpose |
| --- | --- |
| `/browser` or `/browser status` | Versions, connection and permission guidance |
| `/browser path` | Locate the unpacked companion folder |
| `/browser pair` | Revoke old pairing and show a private invitation |
| `/browser test` | Human-requested owned-tab connection check |
| `/browser cleanup` | Human-reviewed cleanup of current-pairing tabs |
| `/browser auto-close on\|off` | Human-confirmed safe cleanup opt-in for this pairing/session; default off |
| `/browser keep TABID` | Protect an owned tab from automatic reuse/cleanup |
| `/browser release TABID` | Confirm removal of keep-open protection |
| `/browser permissions` | List read/browsing grants and exit-cleanup state |
| `/browser allow-read ORIGIN` | Human-confirmed session read/find/screenshot permission |
| `/browser allow-browse ORIGIN` | Human-confirmed navigation/scrolling/reads on existing tabs |
| `/browser revoke-read [ORIGIN\|all]` | Revoke one/all read grants; separate browsing grants remain |
| `/browser revoke-browse [ORIGIN\|all]` | Revoke one/all browsing grants; separate read grants remain |
| `/browser scripts` | Enable/disable JavaScript for this session; default off |
| `/browser forget` | Run opted-in safe cleanup, then revoke pairing/grants |
| `/browser stop` | Stop bridge and invalidate credentials/grants |
| `/browser start` | Start again; pair again afterward |

## Tools

`browser` provides non-secret status. The ten action tools are:

| Tool | Purpose |
| --- | --- |
| `browser_tabs` | List/create/close/keep/release current-pairing owned tabs |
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
pi extension + explicit approvals / exact-site session grants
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

**Still seeing prompts:** `/browser permissions` must show the exact origin and intended grant kind. A read grant does not cover navigation/scrolling. New tabs, clicks, typing, keys and scripts always ask; kept/edited/filled/editor-bearing/unmonitored tabs also ask before navigation. Grants expire with the session or pairing.

**Upgrading or stale versions:** fully restart pi (not only `/reload`), reload the companion at `chrome://extensions`, then pair again. Native JavaScript modules can remain cached after a reload. `/browser status` shows host/companion versions; older companions cannot use new scoped-browsing/cleanup capabilities. Re-add chosen grants and opt into exit cleanup again after pairing. Existing tabs are not adopted automatically.

## Development and verification

From the source checkout:

```sh
npm test
npm run check:source
npm run check:package
npm run smoke:pi
```

- Tests cover transport authentication, read/browse grant denial/revocation, redirects/no replay, ownership/keep protection, conservative cleanup, runtime guidance and source-export checks.
- `smoke:pi` uses the real pi loader and a **simulated** companion, never automatic approval against a user's real profile.
- `smoke:companion` uses a **fresh unsigned-in Chromium profile** and local fixture pages. It tests browser actions, scoped navigation/scroll/redirect rejection, actual trusted-interaction detection and cleanup preserving kept/edited/personal tabs, without a Claude helper/account.

Set `PI_TEST_CHROME` to an installed Chromium/Chrome for Testing executable supporting `--load-extension`, then run `npm run smoke:companion`. No browser is downloaded automatically. `PI_INSTALL_DIR` can point the loader smoke test at your pi installation.

The CI workflow runs tests and source/package checks on Windows, Linux and macOS; a configured workflow is not a claim that those hosted runs or real-browser tests have already passed.

## Share or publish

This repository contains **only this standalone project**. See [RELEASING.md](RELEASING.md) for reviewing/staging source, creating your GitHub repository and optional npm publishing. The package remains `private: true` to block accidental **npm** publication; this does not prevent GitHub sharing or pi local/Git installation.

Repository metadata points to [james-margetson/pi-browser-bridge](https://github.com/james-margetson/pi-browser-bridge), with [private vulnerability reporting](https://github.com/james-margetson/pi-browser-bridge/security/advisories/new) enabled. The project’s scripts never authenticate, commit, push or publish automatically; maintainers must deliberately review and publish releases.

## License

MIT for this project's original code and artwork. Chrome, pi and website content retain their own terms. No proprietary Claude extension, assets, executable, account data, copied system prompt, backups or research dumps are included.
