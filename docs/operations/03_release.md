# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds). Changing the label strands macOS installs older than `keepMacAppName` in `DesktopUpdates.ts`: they are renamed and do not relaunch, so wait until few remain.

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.

## Fox for Mac

The public beta ships for Apple silicon: a DMG for new users, and the files that an installed Fox updates from.

1. On Apple silicon, build a local checkout of FoxDB with `scripts/fox-mac/build-foxdb.sh <foxdb-source> <output>`. This remaps Rust source paths in both executables. Copy the output folder to the build host if needed.
2. No release policy key is set for Fox. Before the build, make sure that `FOX_RELEASE_POLICY_PUBLIC_KEY` is empty in the shell and in every env file of the checkout. The key is fixed in the build: with one, Fox refuses every update file that is not signed with it. Without one, updates still install by themselves within about a day, but these fields of the [release policy](../internals/19_release-policy.md) do not work: `minimumVersion`, `required`, `reason`, `installBy`, `rolloutPercentage` and `withdrawn`. Never put them into an update file; Fox then offers no update at all.
3. Run `scripts/fox-mac/build.sh --foxdb-dir <output>` with `FOX_MAC_HOST` and `FOX_MAC_DIR` set. It checks the unsigned app and transfers it to the Mac.
4. On the Mac, use `release-mac.sh --identity "Developer ID Application" Fox.app <output>` with the notarization configuration in that script. If running a copied script, copy all of `scripts/fox-mac` and set `FOX_RELEASE_CHECK` to `scripts/fox-release-check.sh` in the Fox checkout.
5. The signing script verifies the mounted disk image before saving it. If it was built under a different account, set `FOX_BUILD_USER` and `FOX_BUILD_ROOT` to that account name and checkout path for the scan.
6. Copy the DMG, ZIP and JSON from the Mac into one empty folder and run `node scripts/fox-mac/update-files.ts <folder>`. The JSON holds the version, sizes and hashes of the notarized files, and the script stops if a file differs, or if the ZIP holds another version. It adds a block map for each and the feed file: `beta-mac.yml` for a beta, `latest-mac.yml` for a stable version. Any other version is refused.
7. For Linux, run the **Build Fox Linux packages** workflow. Take the AppImage, the `.deb` and the `*-linux.yml` file. Fox installs nothing on Linux; it reads that file only to name the new version. Without it, Fox on Linux reports that it is up to date.
8. Create a **draft** release with the tag `v<version>`, and mark a beta as a prerelease. Upload every file except the JSON, compare the list with your folder, and only then publish. The tag must equal the version in the feed, or Fox refuses the release.
9. Copy the DMG's SHA-256 into the version's file in [release notes](../releases/). Use those notes and the checked DMG for the public release.

If the newest release has no Mac files, Fox offers the next older one that is newer than the installed version.

An installed Fox accepts an update only if its hash matches the feed, its version is higher, and macOS confirms the same signing team. Never sign a release with another team: every installed copy would refuse it.

The app exposes the full release version from its package manifest. The two standard macOS bundle version fields use the numeric version, and the DMG name uses the full version carried in `FoxReleaseVersion`.

### Checks of the update on a Mac

Do these before you publish the first release that can update, and after a change to the updater. You need a test build **A** with a lower version, made with `build.sh --mock-updates` and signed with your Developer ID by `release-mac.sh --test`, and a notarized build **B** with a higher version. A build made with `--mock-updates` reads updates from `http://localhost:3000`; the release check refuses it, and no other build can be pointed there. Copy A to Applications.

1. `codesign -d -r- /Applications/Fox.app` names `com.foxapp.desktop` and your team in `certificate leaf[subject.OU]`.
2. Unpack B's ZIP with `ditto -x -k`. `codesign --verify --deep --strict`, `spctl --assess --type execute -v` and `xcrun stapler validate` accept the app, and its `FoxReleaseVersion` is B's version.
3. **Update:** serve B's ZIP, block map and feed file with `python3 -m http.server 3000 --bind 127.0.0.1`, open A and update. B opens under the same app name, and Accessibility and Screen Recording are still granted.
4. **Other team:** sign B with another certificate and write the feed for it by hand. A refuses it, stays intact, and its server runs again.
5. **Changed app:** alter one file in B without signing it again, and write the feed for it. A refuses it.
6. **Swapped file:** download the good B, then replace the ZIP in `~/Library/Caches/fox-desktop-updater/pending` with the one from step 4 before you choose the update. Fox downloads again and never installs the replacement.
7. **Old version under a new name:** give an older signed ZIP a higher version in its name and feed. A says which version it contains and stays.
8. **Places:** run A from the disk image, and from Downloads with quarantine. It says "Move Fox to Applications to update", and running work goes on.
9. **Full disk:** fill the volume after the download, then update. A stays intact.
10. **Interrupted:** `kill -9` Fox during the download, and again right after you choose the update. A or B opens, never neither.
11. **Busy:** start an agent and a long terminal command, then update. Fox waits and names them; **Update now** names what it stops.
