# Changelog

## 0.4.0 — scoped browsing and opt-in safe exit cleanup

- Human-confirmed `/browser allow-browse ORIGIN` adds exact-origin navigation/scrolling/reads on existing owned tabs. New tabs, clicks, typing, keys, scripts and other tab operations still ask. No skip-all mode.
- Independent read/browse revocation, combined read coverage, 32-origin total bound, capability negotiation and origin attestations. Redirects/state changes after an action never trigger replay; guarded scroll executes inside the origin-checked document.
- `/browser auto-close on|off` enables conservative, best-effort cleanup for this pairing/session only; default off. Graceful session teardown, stop, forget and re-pair may close eligible current-owned tabs. Crashes/disconnection cannot guarantee cleanup.
- Enforced keep-open markers via `/browser keep TABID`, confirmed `/browser release TABID`, `browser_tabs keep/release`, and `browser_navigate keepOpen=true`. Kept tabs are protected from automatic navigation/cleanup; false never removes protection. Reviewed cleanup also excludes kept tabs.
- Owned-document interaction tracking and conservative safety probes skip edits, forms/editors, loading/unmonitored or changed documents during automatic closure. Important/custom unsaved state should still be kept explicitly. No new Chrome permissions or persisted approval settings.
- Updated runtime guidance, README, security disclosures and release checks. 63 unit tests, real pi-loader/simulated-companion coverage including opted-in shutdown, and fresh unsigned-in Chromium verification of scoped browsing, redirect classification, actual trusted-interaction detection and safe cleanup.

## 0.3.0 — standalone GitHub preparation and tab lifecycle guidance

- Original runtime browser instructions explicitly require reusing one task working tab, approved cleanup, preserving kept/unsaved-work tabs, and reporting any tabs left open. Navigation/tab descriptions carry those rules too.
- Human-only `/browser cleanup` previews current-pairing tabs and confirms a bounded cleanup snapshot. Changed/unavailable tabs are skipped; uncertain closes are never replayed. No automatic exit cleanup or personal-tab adoption.
- Host and companion versions are visible in status. Stale scoped-read support produces restart/re-pair guidance instead of a missing-capability error.
- Standalone README, BROWSING.md and GitHub/manual-publishing instructions; source/package content audits and CI source checks.
- No Claude system prompt or proprietary extension files are redistributed. No broader automatic navigation permission mode has been added.
- Preparation tooling never automatically pushes to GitHub or publishes to npm/the Chrome Web Store. Repository metadata and private vulnerability reporting are configured for james-margetson/pi-browser-bridge; publication remains a deliberate maintainer action.

## 0.2.0 — opt-in scoped session reads

- Human-command `/browser allow-read ORIGIN` grants read/find/screenshots for the current paired pi session after a clear confirmation dialog. No wildcard, subdomain, path or persistent allow-all grants.
- `/browser permissions` lists grants; `/browser revoke-read [ORIGIN|all]` revokes them and cancels in-flight grant-backed reads. Pairing changes, stop, reload and exit clear all grants.
- Navigation, clicks, typing, keys, scrolling, scripts and tab operations still require individual approval. Headless calls remain blocked.
- Companion capability negotiation fails closed for old versions. Host-only guards are checked against actual documents; screenshots pin the top-frame loader. Results require origin attestation, and cross-origin redirects return no out-of-scope text/image.
- 37 standalone tests plus real pi-loader/simulated-companion and fresh isolated Chromium checks, including scoped reads and redirect rejection.
- Upgrade requires reloading the Chrome companion and pi, then re-pairing and explicitly granting desired site scopes. No user profile is automatically granted access during development.

## 0.1.0 — experimental preview

- Independent Pi Browser Companion with original code and artwork; no Claude account, Claude Code executable, proprietary extension or cloud bridge dependency.
- Session-scoped bearer-authenticated loopback pairing with exact Host/Origin checks and single-browser pinning.
- Ten browser tools plus connection status; all model actions require human approval.
- Companion-owned tabs, visible tab groups, targeted screenshots and input through Chrome APIs.
- Page JavaScript off by default, enabled only by an explicit human command for the session.
- Windows/Chromium isolated-profile verification and real pi loader smoke tests. Other platforms and model/provider combinations remain unverified.
- Public release preparation only; no npm or Chrome Web Store publication has been performed.
