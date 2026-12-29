# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. Direct access, Tailscale,
SSH, and T3 Connect change how the client reaches the server; they do not introduce a different
execution model.

## Identity is independent of the route

- An environment keeps its ID across restarts and endpoint changes. Repository identity can
  correlate clones across environments (preferring `upstream` for PR features, grouping forks by
  `origin`), but work never silently crosses environments.
- [Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts) publishes
  atomically and retains repair state so concurrent initializers choose the same winner; do not
  sweep that recovery state as temp cleanup.
- **Routes are untrusted hints.** Only the connecting client can prove reachability. Never fall back
  to loopback when a shareable endpoint is unavailable (loopback names the client's own machine).
  Verify a direct or learned route answers as the expected environment before sending credentials,
  and never let a token paired over HTTPS downgrade to plain HTTP.
- Pull request routing trust covers the saved route set: adding or changing a route revokes trust;
  reordering does not.

## Paired computers

[`PairedComputers`](../../apps/server/src/pairing/PairedComputers.ts) pairs two computers of one person.
Pairing exchanges keys; it uses neither the server's own port nor its sessions.

- **A separate door.** [`PairDoor`](../../apps/server/src/pairing/PairDoor.ts) is a TLS 1.3 listener on
  private addresses. It is open only while a code is shown, two people decide, or a pair exists. Both
  sides show a self-signed certificate and check the other's SHA-256 against the saved one. The key is
  in `ServerSecretStore`; a file mode of 0600 is its only protection from other users of the machine.
- **TLS knows no address.** `PairClient.connect` runs over any `PairWay`: a socket to an address, or a stream
  through the [relay](./19_fox-link.md). "Private addresses only" is a rule of the TCP listener.
  `PairDoor.accept` takes relay streams and asks for the one key that each is for.
- **A pair keeps one secret.** Both sides take it from the TLS exporter of the connection that proved the
  code. It lies next to the key, not in the database.
- **The code never travels.** Each side proves it with an HMAC over both certificates and two nonces, so
  a device that relays the messages has the wrong certificates. scrypt makes guessing slow. One use or
  five minutes end it; a key gets five wrong tries, and all keys together 20.
- **Both people agree.** Nothing is saved before. The joining computer asks for an access, the one with
  the code decides last and can only allow less.
- **Beacons are hints.** While a code is shown, [`PairFinder`](../../apps/server/src/pairing/PairFinder.ts)
  sends the name and port by multicast. Anyone can fake one; the proof then fails.
  Each address is an entry of its own and the page selects none.
- **Workers are ordinary peer links.** [`PairedWorkers`](../../apps/server/src/pairing/PairedWorkers.ts)
  signs the other computer in with a session it stores in the pair's row, and links to
  `https://p-<key>.fox-pair.invalid`. [`PairRoutes`](../../apps/server/src/pairing/PairRoutes.ts) is the
  server's `HttpClient`: it carries that origin over the pair's connection and nothing else can resolve
  it. A layer that provides `FetchHttpClient.layer` again cannot reach paired computers.
- **The door forwards a fixed list.** `LINK_ROUTES` in `PairDoor` names what a link needs. The main server
  still checks the token. A connection must finish TLS in 3 seconds, and strangers cannot take the places
  of saved keys.
- **A right received is no order to use it.** `theirAccess` is what the other computer says. Work goes
  there only if `sendsWork`, which only the person here sets, is on too. That holds for a link made
  another way as well, and an unreadable pair table counts as off.
- **A pair keeps one session.** Its row, not its token, holds the access (claim `pair`), so running work
  stays its own when the access changes. _Memory only_ and _Remove_ revoke it, and
  [`endedWork`](../../apps/server/src/pairing/endedWork.ts) stops its runs. The greeting names the live
  session; a computer that holds another one, or gets a 401, signs in again.
- **A person answers across a pair, once.** `/api/links/thread/request`
  ([`linkAnswerHttp`](../../apps/server/src/peer/linkAnswerHttp.ts)) takes an answer for a thread whose
  `linkOrigin` is the pair's own session and not adopted. It takes `accept`, `decline` or a question's
  answers, never a lasting decision. Both computers hash what the card shows
  ([`requestContent`](../../packages/shared/src/requestContent.ts)), and another hash is refused as changed.
  It also checks the answers against the questions itself. `PairedWorkers.mayAnswer` runs again right before
  the dispatch and holds no lock, so ending the right waits for no answer. On the sending side only the
  `peerLinks.answerThread` RPC offers it, and only to a session that `EnvironmentAuth.isPersonsClient`
  accepts. That guards Fox's own ways, not the computer: a program that reads the pair's token in the state
  folder, or that has `access:write` and pairs a client of its own, can answer too.
  A refusal is kept in the task's `remoteChild.declined`, and its result to the parent starts with it.
- **On or off comes from the pair.** The list of computers shows the pair's greeting, which the door
  answers. A link asks the main server behind that door, over a request of its own on the same encrypted
  way, and only once per listing. `linksAsPaired` lets the pushed answer of the pair win for paired links.
  A computer that just went away is greeted at every `watch` for a minute, since it may be restarting, and
  at once when work gets through to it.
- **Each direction counts by itself.** A computer that greeted this one directly within one and a half
  `contact` periods is on, even if this one's own greeting fails. `oneWay` is set only when it came by
  after such a failure and another try then failed too; until then it may just have been switched off.
- **macOS does not say that it blocks the local network.** A refused program gets `EHOSTUNREACH` at once,
  while a computer that is off takes longer or gives another code.
  [`macLocalNetwork`](../../apps/server/src/pairing/macLocalNetwork.ts) wants that from the computer and
  from another address of the same Wi-Fi or Ethernet network, and the text still says "seems". A VPN that
  cuts off the local network looks the same. The launch agent names the app in
  `AssociatedBundleIdentifiers`, so macOS asks and decides for Fox.app. `NSBonjourServices` is not needed:
  `PairFinder` sends its own multicast and uses no Bonjour.
- **What a pair lets in ends with it.** Codes, clients and sessions made with a pair's session, or with
  one that it let in, carry `paired_session_id`, the pair's own session. They end when it does and when
  its access drops below _Full access_, and they work only while it has that. Dropping it also stops the
  runs that the pair started with full access.
- **Placement compares shares, not free places.** [`bestPlace`](../../apps/server/src/swarm/placementRule.ts)
  decides between the computers that fit. `run_on` of the group, or else the setting `swarmRunOn`, is the
  person's choice and beats the task's `machine`. A worker that another computer may already have
  accepted is never moved. Fields that older computers do not send are optional.
- **An answer is whole only when HTTP says so.** `PairClient.request` wants a length or chunks. A closed
  stream proves nothing.
- **An id is only a claim.** A pair never moves or replaces a link made another way, and an old token is
  sent only to the addresses that its link had.
- **fox-db owns memory sync.** [`MemorySync`](../../apps/server/src/pairing/MemorySync.ts) only carries the
  packets of `fox mem sync` over `/api/pair/memory`, up to 20 rounds at a time. `fox mem sync status` is the
  only record of what is shared. Each contact asks whether a sync is due, so there is no second timer.
- **Fox runs fox-db as the person.** [`FoxPerson`](../../apps/server/src/pairing/FoxPerson.ts) clears the
  variables that name an agent. fox-db still looks at the parent processes; do not work around that. It
  looks for `mem sync` and `--name` in `fox --help`, which opens no store, and never at the version.
- **Another computer's person is not the person here.** `apply --name` gets the name that the person saw
  when pairing. fox-db writes it into the author of every note that a person wrote there.
- **No tool and no command pairs.** Only a client with `access:write` can, as its state holds the code.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's agents work in another
by signing in to the target's `/mcp` as an ordinary OAuth client (`t3code-peer-link`). The receiving
side lists and revokes it in Sharing & access like any other session, and owns its expiry/renewal.

- **Mode ceilings always narrow.** Forwarded calls carry the calling agent's modes in
  `T3-Mode-Limit`, which the receiving `/mcp` can only intersect downward with the link's approved
  access.
- **Non-full-access links are fenced by `linkOrigin`.** Threads launched by a peer link (and their
  derived forks, subagents, and spawned threads) carry an immutable `linkOrigin` stamp enforced in
  shared access rules ([`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts)). Below full
  access, linked work can mutate only threads with the same origin, cannot touch projects, settings,
  scheduled tasks, or further links, and skips project setup scripts and worktree layout commands
  (in a project that declares a layout, a worktree launch or handoff for such a thread fails;
  restoring a missing folder brings back plain checkouts). Full-access links are not fenced because
  their agents already run as the receiving OS user. Being unfenced only answers who asked: a
  layout command still runs only with a person's approval of its text, and for an agent only from
  a thread in Full access, both checked in
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) at every run.
- **Namespace idempotency keys.** All callers on the linking side share one session on the receiving
  side, so idempotency keys must be hashed with the caller's namespace before forwarding.
- **Clients read linked threads as standard thread streams.**
  [`PeerThreadRelay`](../../apps/server/src/peer/PeerThreadRelay.ts) proxies the same stream format
  read-only so there is no second transcript schema to maintain.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects directly to each
environment without proxying traffic. A [hosted pairing URL](../../apps/web/src/hostedPairing.ts)
puts the backend target in the query and the pairing secret in the URL fragment so the secret never
reaches the hosted origin, then strips it from history.

## Desktop previews tunnel loopback

A desktop webview for a remote environment keeps `localhost` URLs and tunnels loopback connections
through `/api/preview/tunnel` on the environment's own origin:

- **Fixed SOCKS5 proxy, not PAC.** Chromium ignores PAC scripts for loopback hosts. Use a fixed
  proxy that routes only loopback through the tunnel (excluding link-local addresses) and never
  falls back directly—a failed or disabled tunnel must error rather than silently load the
  reviewer's own localhost.
- **Media tickets and local-owner check.** Desktop main holds no environment credentials, so the
  renderer supplies a media ticket per connection (also tracking route switches). Because Chromium
  cannot authenticate to SOCKS5 and a forwarded port is a plain local port, on Linux and macOS both
  listeners serve only connections the system attributes to the current OS user (`/proc/net/tcp`
  on Linux, `lsof` on macOS), and a connection whose owner cannot be read is refused. On Windows
  the listeners do not check the owner.

## Access and process ownership are separate

- Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the launcher started
  it; a server discovered already running must survive client disconnect.
- Remote servers outlive client releases. Clients negotiate features via advertised capabilities
  rather than assuming version parity. Process replacement uses the
  [update protocol](./07_server-updates.md).
