# The Fox Link phone page

`link.foxapp.us` serves the Fox web app for phones using Fox Link. The Worker
stores no user data or credentials. The pairing link puts the code and chat address after `#`.
The browser takes them out of the address bar, joins the computer over
`wss://relay.foxapp.us`, and keeps its connection locally. The service workers
support phone alerts, attachments and chat reloads. The site sets no cookies.

The link build uses a small HTML shell, a browser-only startup and the same
on-demand route chunks as the regular web app. The build leaves out cloud sign-in
at startup, desktop startup features, source maps and the separate EPUB preview
page. It still ships the web app's language and feature chunks for use on demand.
The CSP allows first-party assets and the Fox Link socket. The reserved
`.fox-link.invalid` attachment URLs are handled by the service worker.

## Host versions

Use one page for hosts that speak the same Fox Link and web RPC protocols. Beta 8
and later releases that include this change use `https://link.foxapp.us` by
default for the public Fox Link relay. Beta 7 already supports the browser tunnel and can use the same page.
Set `FOX_LINK_PAGE_URL=https://link.foxapp.us` in the environment of its server,
then restart Fox and turn on **Reach my computers from anywhere**. For a host
launched by a desktop app, the variable must reach the server process that app
starts. An explicit empty value disables relay page offers. Overrides are
HTTPS origins, or HTTP localhost for testing. The hosted page allows the
production Fox Link relay. A private relay needs its own page CSP.

A different build version does not reject a link. Fox uses its existing version
messages when it knows one side is behind. An older host can be asked to update
Fox on that computer. If the page is old, reload it. If the browser actually
cannot join, use a new code after checking the host version and connection.
Before publishing an update, verify that both supported host releases can pair,
open a chat, and reconnect. A wire change needs a backward-compatible adapter
or a separately routed page and a host update to choose it.

## Build and check locally

With the workspace dependencies installed, run these commands from the
repository root. Use the workspace's build and process wrappers where required.

```sh
bash infra/fox-link-page/build.sh
bash infra/fox-link-page/dev.sh 18887 18888
node infra/fox-link-page/smoke.mjs http://127.0.0.1:18888 18887
```

The local launcher stages a temporary CSP that allows only the local relay
port, then starts Wrangler in local mode with a disposable home. In a second
shell, run the browser test with the local page already running.

```sh
T3_SCENARIO_LINK_PAGE_URL=http://127.0.0.1:18888 \
T3_SCENARIO_INHERIT_ENV=T3_SCENARIO_LINK_PAGE_URL \
T3_SCENARIO_TIMEOUT_MS=720000 \
  pnpm --dir scripts run scenarios scenarios/hosted-phone-relay.e2e.ts --target web
```

## Publish and verify

1. Keep the prior deployment version ID and a copy of its asset bundle. For the
   first publish, confirm `link.foxapp.us` is available in the site's zone and
   the account is on Workers Free. Avoid changing the relay Worker.
2. Build from the reviewed commit. From the repository root, run the dry run,
   then run the same command with `--dry-run` removed when authorized to publish.

   ```sh
   pnpm --dir infra/fox-link exec wrangler deploy --config ../fox-link-page/wrangler.jsonc --dry-run
   ```

3. Confirm the custom domain has a valid HTTPS certificate. Run
   `node infra/fox-link-page/smoke.mjs https://link.foxapp.us`. Confirm that the
   page has no cookies, reports a first-party CSP, and serves JavaScript for
   both service workers. Check Cloudflare has no challenge, analytics or other
   injection enabled on the hostname and Worker observability is off.
4. Use a fresh mobile browser and a disposable pairing. Check that the phone
   opens the chat, reloads it, reconnects on a short network loss, and loses
   live access when removed on the computer. Repeat with Safari and beta 7
   configured as above. After the deploy, open a chat in a tab that was already
   paired and verify it recovers when its bundle changes.

## Roll back

Use the saved version ID with
`pnpm --dir infra/fox-link exec wrangler rollback VERSION_ID --config ../fox-link-page/wrangler.jsonc`.
If the earlier version is unavailable, rebuild and deploy the previously proven
commit. Run the same smoke and browser checks. The HTML and service workers
revalidate. If an open tab asks for a chunk from another build, reload the page.
A host can suppress page offers with `FOX_LINK_PAGE_URL=` and a restart while
the site is restored. On a first publish, remove the new custom domain only if
the site must come down entirely. Keep the relay online for other clients.

## Cost

The page uses no storage services. Cloudflare serves static assets for free.
SPA fallbacks and unknown paths run the small Worker and count toward Workers
Free's shared 100,000 requests per day. The quota resets at midnight UTC.
A zone or domain fee, if any, is separate. Relay connections still count toward
the relay's own limits. [Static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/),
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[rollback](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/).
