# Publishing this project

This repository is the independent Pi Browser Bridge project. It must contain only its own code, companion, artwork, tests and public documentation. No publishing task needs a Claude account or access to a browser account.

Nothing in the scripts pushes to GitHub, authenticates to npm, configures a remote, commits as you, or publishes to the Chrome Web Store.

## Before sharing

1. Review README.md, BROWSING.md, SECURITY.md, the MIT license and the source. Confirm the permission disclosures match your intended release.
2. Choose your real GitHub repository owner/name. Add correct `repository`, `bugs`, `homepage` and maintainer metadata to package.json if desired. Do not leave invented account URLs in public metadata.
3. Configure GitHub private vulnerability reporting (or your own private security contact) and update SECURITY.md. Do not solicit sensitive reports in public issues.
4. Run the checks below. Review source/package contents yourself; the scanners perform selected checks, not a comprehensive secret scan or security audit.
5. Manually test installation/pairing, tab reuse/cleanup and permission dialogs in a dedicated Chrome profile. Test the OS and model/provider combinations you intend to support. Do not claim every pi model, browser platform or full Claude feature parity.
6. Confirm read-only grants do not cover navigation/actions; browsing grants cover only existing-tab navigation/scrolling/reads, never new tabs/clicks/typing/keys/scripts. Check exact-origin/capability guards, cross-origin content withholding and no replay after redirects. Confirm auto-close is off by default and human/session-scoped, preserves kept/edited/uncertain/personal tabs, and runs without rendering UI during shutdown.
7. Inspect screenshots and issue attachments before sharing. Never include pairing JSON, authenticated page contents, browser profiles, extension backups, copied proprietary files or personal research dumps.

## Verify from the source checkout

```sh
npm test
npm run check:source
npm run check:package
npm run smoke:pi
```

The pi-loader smoke test requires an installed pi; `PI_INSTALL_DIR` overrides its lookup directory. The isolated browser test requires an installed Chromium/Chrome for Testing executable supporting `--load-extension`:

```sh
# Set PI_TEST_CHROME to your browser executable first.
npm run smoke:companion
```

It creates a new temporary profile and local fixture pages; it never grants or uses your personal browser session. Real-user acceptance testing remains manual.

## Create your GitHub repository

1. Create an **empty repository** under your own GitHub account. Do not upload a surrounding development workspace.
2. Open a terminal in **this project's root**—the folder containing this README/package.json/companion.
3. Run the tests and source audit above, then inspect `git status` and the files you intend to publish.
4. If Git has not already been initialized, run `git init -b main`.
5. Stage and review the source, then commit using your own Git identity:

```sh
git add .
git diff --cached --stat
git diff --cached
git commit -m "Initial standalone Pi Browser Bridge release"
```

6. Replace the example URL below with the **actual empty repository you created**, then run:

```sh
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git remote -v
git push -u origin main
```

Authentication is your own normal GitHub/Git setup. These commands are instructions for you, not actions performed by this project. A prepared checkout may already have an empty local `main` repository, with no remote or commits.

After pushing, verify the README artwork/links render, CI runs, and a fresh download/clone can be installed with `pi install .`. GitHub can generate source ZIPs for release tags. Review any extra release attachment before uploading it.

## Optional npm publication

`package.json` intentionally has `"private": true`. This blocks accidental **npm** publication; it does not prevent public GitHub hosting or pi local/Git installation. The npm name is a working name, not a reserved/published package.

If you later want npm distribution:

1. Choose a package name you control (for example your own scope), update metadata/README commands, and remove/set false the private flag only when ready.
2. Run tests and source/package checks.
3. Create and inspect the runtime tarball:

```sh
npm pack --dry-run --json --ignore-scripts
node -e "require('node:fs').mkdirSync('dist', { recursive: true })"
npm pack --ignore-scripts --pack-destination dist
```

It should contain only the standalone runtime, companion, artwork and public docs/license. Tests/release scripts stay in the source repository, not the lean runtime tarball.

4. Authenticate to your npm account yourself and publish deliberately:

```sh
npm publish --access public
```

The prepublish hook runs tests/audits but does not choose or authenticate an account. Test the actual published package in a clean pi installation before announcing it.

## Companion identity and Chrome Web Store

`companion/manifest.json` has an independently generated **public** extension key whose ID is pinned in `bridge/identity.mjs`. It is not a private signing key or a copied Claude identity. Changing it requires updating the pin and re-testing pairing.

This preview supports **Load unpacked**, not a published Chrome Web Store listing. Store distribution can assign a different extension ID and has separate policy/disclosure requirements. That path requires additional work and testing.

## Updating installed copies

Fully restart pi after updating source, reload the companion at `chrome://extensions`, and pair again. Native JavaScript dependencies may remain cached after `/reload`. Use `/browser status` to inspect versions. Re-pairing clears grants/cleanup opt-in and never adopts old tabs. Previously enabled safe cleanup may close eligible tabs before revocation; other old tabs remain for manual Chrome cleanup. Users must explicitly choose new grants and cleanup opt-in for each pairing/session.
