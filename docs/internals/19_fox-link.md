# Fox link

[`infra/fox-link`](../../infra/fox-link/README.md) relays bytes between two paired devices that have no
direct way to each other, and sends Apple alerts. It is not [T3 Connect](./06_t3-connect.md): there
are no accounts, and it never holds a credential for an environment.

## The relay is not trusted

- **TLS runs inside.** The relay hands over a byte stream, nothing more. Whoever uses it must run the
  pairing's TLS over it and check the paired key before sending anything, exactly as on a direct
  connection. `openToPeer` takes that step as `secure` for both ways. A direct address can belong to a
  stranger on another network, so a wrong key there means "try the next way".
- **A room's name is a hash of both keys and a salt.** The relay can therefore check membership without
  a first-come rule, and no third key fits an existing room. Do not replace it by a random name with
  stored members: whoever came first would then own the room.
- **Rooms for a pairing code are different.** The two do not know each other's key yet, so the first two
  keys stay and the room ends after ten minutes. The relay sees a hash of the code and could test codes
  against it. It must come from scrypt, and the pairing's own proof over both certificates stays
  necessary.
- **Each claim is signed for one relay, one action, one body and one moment.** A nonce makes it single use.
  The signature uses the device's TLS key; its fixed prefix cannot occur in a TLS 1.3 signature.

## Constraints that are easy to break

- **No Cloudflare types in `src/core`.** The same rules must be able to run on a normal server.
- **Nothing is written per message.** Counts live in the socket's attachment, which survives
  hibernation. A row per message would use up the free plan first. A connection reports its use to the
  day's budget in portions, after the fact: a claim in advance let idle connections use up the day.
- **No timers, no outgoing connections and no `accept()` in a room.** Each keeps the object awake and paid for.
- **Pings are answered without waking the room.** Computers use protocol pings, browsers the text `ping`,
  which Cloudflare answers. Neither is counted, as neither costs anything. A ping through the tunnel does
  cost, so the app sends one only once a minute (`pingFor` in `runtime.ts`).
- **A browser is a guest of its computer.** The computer's claim for a room says `vouch`, the browser's says
  `guest`. The room lets the guest in only while the access of the computer that vouched is valid, and counts
  it under the same invite. The vouching is part of the computer's signed claim and names the room, so there
  is no pass that could be taken elsewhere.
- **The relay has no back pressure.** The client's window per stream is what keeps its memory small. The
  relay also asks each reader every MiB to return a random mark, and cuts it off at 24 MiB without
  one. Other messages, such as a ping, prove nothing: a device can send while it does not read. What
  replaced connections still hold counts too, so reconnecting gives no fresh allowance.
  After three minutes one that never closed is forgiven, because a device that changed networks leaves such
  connections behind. Before 96 MiB are held in all, the room starts anew and frees them.
- **A limit names what ran out.** Only connections, messages or data may stop new connections for everybody.
  When only new pairs or alerts run out, known pairs must not notice.
- **One pace per connection to the relay,** not per visit of the other device. The relay counts by connection.
- **Apple is asked outside the room's queue,** or a slow answer would hold up connections.
- **An end is recorded for an unknown room too.** Otherwise a removed device could make the room afterwards.
- **A close code can arrive seconds late,** so the relay says it in a message first.
- **All rooms must show Apple the same token,** or Apple refuses them for changing it too often. That is why
  it is signed without randomness and for a rounded time.

## Where it plugs in

[`PairRelay`](../../apps/server/src/pairing/PairRelay.ts) keeps one `RelayLine` per paired computer while the
person has it switched on. A browser in another network comes in by a QR code, see below. The native phone
app and pairing two computers by code do not use the relay yet.

- **The relay decides nothing.** What it says is shown to the person and tells when to try again. A stream
  must show the pair's key right after TLS, before a request is read, so no stranger meets the door by way of
  the relay. The door also refuses every step of pairing there. So a code that is on show cannot be tried
  over the relay, not even by a computer that is paired already.
- **Direct first.** `connectTo` in [`PairedComputers`](../../apps/server/src/pairing/PairedComputers.ts) tries
  the saved addresses side by side for 4 seconds, then the relay. It does not use `openToPeer`, because a
  direct way is a plain socket there. Where only the relay worked, requests go there at once and each
  contact tries the addresses again.
- **A greeting costs, a line does not.** Over the relay the two greet each other every 15 minutes, not every
  minute. In between, the line shows whether the other one is there.
- **TLS over a stream:** always `tlsOver` (`@t3tools/shared/foxLink/nodeStream`), which gets the stream and makes
  the TLS socket for either side. Never `Duplex.fromWeb` or `nodeStreamOf` below TLS: Node drops decrypted
  data that nobody has read yet when the stream below closes, without an error. `tlsOver` waits until the
  socket has given everything away, closes the stream with it and gives a handshake 15 seconds.
- **Both sides end:** call `end()` on the TLS socket before `destroy()`, or the other side gets an error after a
  complete transfer. A stream takes one of 32 places until it is read to the end or destroyed. Following
  more chats than that at once does not work over the relay.
- **When an answer is complete:** only when HTTP says so, by `content-length` or the last chunk. A TLS socket
  that closes without `end` has failed. A plain `end` proves nothing either: the relay can end a stream
  early, and Node reports that as a normal end. A finished write does not prove that anything arrived; the
  other side's answer does.
- **Network is back, app opened, computer woke:** `retryNow`. Without it, a device can take 90 seconds to
  return. It also tries again where the relay refused.
- **The invite word** lies with the switch and the address in one secret, `pair-relay`. It is in no snapshot
  and no log. Another address forgets it, as it was meant for the old relay.
- **Remove** says goodbye first, then calls `endRoom`. An end that the relay did not take is kept and tried
  again for 30 days. Pairing again makes a new salt, so an ended room does not matter to it.
- **Still open: pairing apart.** `linkCodeRoom` in `PairedComputers.join` and where the code is shown.

## A browser in another network

[`BrowserLinks`](../../apps/server/src/pairing/BrowserLinks.ts) is the computer's side,
[`computerTunnel`](../../apps/web/src/connection/computerTunnel.ts) the browser's.

- **Its own channel, as a browser cannot run TLS over a stream.**
  [`secureChannel`](../../packages/shared/src/foxLink/secureChannel.ts) agrees on fresh P-256 keys, mixes in a
  32-byte secret, lets both sides sign the transcript with their device key and seals each frame with
  AES-256-GCM and a counter. An end is a sealed frame too, so the relay cannot cut an answer short
  unnoticed.
- **The secret never reaches a server.** It stands behind `#` in the QR's address. The first browser to
  prove it gets a secret for the pair. The code is used up only when the room of the pair is open, so a relay
  that refuses this room costs no code. After that both check each other's key.
- **One room for all codes of a computer.** New codes wait in the same room (`door`), which the computer makes
  anew within a day. The first bytes of a browser's greeting are a hint made from its secret, which tells
  the computer the code that it means. The hint decides nothing; the channel proves the secret.
- **One device key per browser and computer.** A browser that scans again keeps its key. Both sides store the
  new pair beside the old one, and the old pair and its session end only after the new sign-in. A scan
  that is given up therefore costs no access.
- **A browser spends from the budget of its computer,** the one that vouched for it. A return of the same line
  within ten minutes is no new connection, and pauses between dials grow.
- **The dialog hears why.** `offerBrowserLink` returns a reason when there is no way through the relay, and
  `browserLinkProgress` says when a device has used the code.
- **The relay way gives no rights.** The browser still trades the normal pairing token for a session,
  so scopes, expiry and the device list are the same. Revoking the device, or letting the code
  expire, also ends its room. `BrowserLinks` learns the session from the token answer.
- **Requests reach the main server from no address,** so nothing takes them for this computer. Proxy
  headers are dropped. The host name is made from the computer's key, because the sign-in's key proof
  names it.
- **Pictures, sound and files come through a service worker.** [`sw-relay.js`](../../apps/web/public/sw-relay.js)
  passes requests for `/api/assets/` of the computer to the page, and
  [`relayFiles`](../../apps/web/src/connection/relayFiles.ts) fetches them over the tunnel. The signed address
  decides what may be read, as without the relay. One answer is at most 32 MiB, checked on both sides. A
  player gets ranges of 4 MiB. A link to such a file cannot be opened as a page; it is saved instead.
- **One connection per browser.** All tabs have the same key and so the same seat in the room. The tab that
  holds a Web Lock has the connection, and the others reach it over a `BroadcastChannel`
  ([`browserTabs`](../../packages/shared/src/foxLink/browserTabs.ts)). When it closes, the next one takes over.
  Without Web Locks, a tab that was sent away rests for a minute instead of dialing again at once.
- **The page forgets the code at the first look.** `takeHostedPairingRequest` moves the token, the secret and
  the chat out of the address. The person sees the computer's name before the token is sent.
- **Phone page.** The host uses `https://link.foxapp.us` unless `FOX_LINK_PAGE_URL` names a different trusted origin.
  Without it no QR uses the relay. Whoever controls this page can read everything the browser sees, so it
  must not be the relay.

The phone can use the same client. It needs Web Streams and `crypto.getRandomValues`, and a notification
extension to open what `sealAlert` made.
