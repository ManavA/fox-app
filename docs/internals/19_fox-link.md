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
- **No automatic ping answers.** Cloudflare answers them without waking the room, so nobody could count
  them. Computers use protocol pings, which are free; other clients send a counted `ping`.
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

Not wired yet. The pairing code (`apps/server/src/pairing`) needs:

- **TLS over a stream:** always `tlsOver` (`@t3tools/shared/foxLink/nodeStream`), which gets the stream and makes
  the TLS socket for either side. Never `Duplex.fromWeb` or `nodeStreamOf` below TLS: Node drops decrypted
  data that nobody has read yet when the stream below closes, without an error. `tlsOver` waits until the
  socket has given everything away, closes the stream with it and gives a handshake 15 seconds. So
  `PairClient.connect` must take a function that makes its socket, instead of a stream in `via`, and the
  part of `PairDoor` that calls `new TLSSocket(stream)` must do the same.
- **Both sides end:** call `end()` on the TLS socket before `destroy()`, or the other side gets an error after a
  complete transfer. A stream takes one of 32 places until it is read to the end or destroyed.
- **When an answer is complete:** only when HTTP says so, by `content-length` or the last chunk. A TLS socket
  that closes without `end` has failed. A plain `end` proves nothing either: the relay can end a stream
  early, and Node reports that as a normal end. A finished write does not prove that anything arrived; the
  other side's answer does. `PairClient.request` waits for the response's `end` and fails on `close`; keep that.
- **Network is back, app opened:** call `RelayLine.retryNow`. Without it, a device can take 90 seconds to return.
- **Out:** `PairedComputers.ask` tries the saved addresses. After them it opens a stream with
  `RelayLine.open` and gives it to `PairClient.request` as the socket below TLS.
- **In:** a `RelayLine` per pair while pairs exist. Its `onStream` hands each stream to the TLS server in
  `PairDoor`. The door's check for private addresses must not apply to these.
- **Kept per pair:** the hash of the other device's public key (`linkKeyId`) and a pair secret from the
  TLS exporter of the pairing connection (`exportKeyingMaterial`). An older pair can get both at its
  next direct contact.
- **Remove:** `endRoom`, also when the other device is off.
- **Pairing apart:** `linkCodeRoom` in `PairedComputers.join` and where the code is shown.

The phone uses the same client. It needs Web Streams and `crypto.getRandomValues`, and a notification
extension to open what `sealAlert` made.
