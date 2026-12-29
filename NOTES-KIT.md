# FoxKit

The handoff is 6ddb2e6f75. FoxServer is unchanged. RemoteServer accepts a direct pairing link, a bearer, or a loopback desktop host’s rotating bootstrap token callback. Pass a FoxModel for new chats. Credentials stay in memory. The host owns persistence and token issuance.

I adapted the owner’s per-connection request tracking, cancellation, and resume approach. The transport and projections use Fox’s contracts. Reconnect restores subscriptions with event-log or terminal generation cursors and never retries commands.

Run `node scripts/fox-kit.ts` to regenerate. `vp test run scripts/fox-kit.test.ts` checks drift. In apps/mac, `FOX_KIT_LIVE=1 swift test --disable-sandbox` starts an isolated Replay server and exercises pairing, shell, chat, send, stop, terminal echo, resize, reconnect, rename, archive and restore. Seven Swift tests passed. FoxKit also compiled as a static library for arm64 iOS 17. Desktop bootstrap passed separately against the built server.

Run `swift run --disable-sandbox -c release fox-kit-probe` with FOX_PAIRING_LINK or FOX_SERVER_URL and FOX_BEARER_TOKEN. Three local bearer runs with one project and six chats took 17.40–41.92 ms from main to first shell, with 13.02–13.09 MiB peak RSS. These measure the probe alone.

Direct connections only. No relay, DPoP, disk cache or background lifecycle handling. Terminal writes require UTF-8. Tool and question rows are summaries. Please expose question IDs and approval decisions, model selection and queued delivery in the shared interface.
