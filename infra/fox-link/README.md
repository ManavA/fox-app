# Fox link

A small relay for two devices of one person that cannot reach each other directly, and a sender for
iPhone alerts. One Cloudflare Worker with three kinds of Durable Object. No accounts, no other service.

Fox always tries the direct way first. Over the relay, the devices still talk TLS with each other,
with the keys they exchanged when they were paired. The relay passes the bytes on and cannot read them.

Why it is built this way: [19_fox-link.md](../../docs/internals/19_fox-link.md).

- `src/core`: the rules, in plain TypeScript. Its tests run in Node with `node:sqlite`.
- `src/worker.ts`: the thin Cloudflare layer. A version for a normal Linux server would replace this file only.
- `packages/shared/src/foxLink`: the protocol and the client.

## What the operator can see

| Sees                                                                 | Does not see                          |
| -------------------------------------------------------------------- | ------------------------------------- |
| Hashes of device keys, and which two belong together                 | Code, chats, notes, file names        |
| When they are connected, how many messages and bytes pass, how large | Names of devices, people and projects |
| IP addresses while a request runs (`wrangler tail` shows them live)  | The details of an alert               |
| The iPhone's push token, which alert text was sent and when          | The code two devices are paired with  |

Cloudflare sees the same. Apple sees the push token, the fixed text and an encrypted block.
The operator can also cut connections. It cannot add a device to a pair or pose as one.

## What is stored

| What                                                                   | Until                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------ |
| Per pair: first and last day of use, whether it was ended              | 30 days after the last use, or after it was removed    |
| Per open connection: its network address and invite name               | The connection closes                                  |
| Per pair: random numbers of the latest connections                     | The next connection after 10 minutes, or with the pair |
| Per pair: iPhone push token                                            | Alerts turned off, pair removed, or Apple rejects it   |
| Per pairing code: hashes of the two keys                               | 10 minutes, or a day in the room for browser codes     |
| Per pair: when each device was last there                              | With the pair                                          |
| Per pair: which device vouched for its browser, and under which invite | Its invite or registration ends, or with the pair      |
| Per day: counts per pair, key hash, invite and hashed IP               | Midnight UTC                                           |
| Registered device key hashes and grant and expiration dates            | Lease expiration and daily cleanup                     |

In the day's counts, IP addresses are hashed with a random number that is deleted with them. Until then,
someone with access to the Cloudflare account could test addresses against it. An open connection carries
its address in the clear (for IPv6 only the first half), because each new day needs a new hash of it.
Cloudflare keeps that with the connection, also while the relay sleeps. Logs are turned off.
Cloudflare can restore a Durable Object's database for up to 30 days, so deleted rows may live on there.

## Set it up

You need a Cloudflare account that holds the domain. Start in the top folder of this repository:

```sh
pnpm install --filter @t3tools/fox-link
cd infra/fox-link
npx wrangler login
npx wrangler deploy                          # also connects relay.foxapp.us and gets its certificate
curl https://relay.foxapp.us/                # answers: Fox link
```

Run all commands further down in `infra/fox-link` too.

With `REGISTRATION=on`, supported hosts can register their device key when the owner turns
the relay on. For a host that needs an invite, add a secret named `INVITE_<NAME>`. Generate
a word with at least 20 characters and at least eight different characters. Save it under
**Advanced** in Fox. Use a different word per computer so you can revoke access to one at a
time. The relay stores the invite name alongside usage counts and open connections.

A browser never gets a word. The computer that shows the code says in its own signed request that it
vouches for the other device of that room. The browser is then let into
that room under the computer's invite or registration, and only while the computer has access.
Browser use counts toward the computer's limits. A computer keeps one room a day for its browser codes.
Hosts with a built-in phone page use `https://link.foxapp.us`. Set `FOX_LINK_PAGE_URL` to override it, or to enable the page on beta 7. See the [phone page runbook](../fox-link-page/README.md).
Without that page the host does not offer a relay link to a phone browser.

To take back one invite, delete only its secret. An existing connection using it ends at
the next message.

```sh
pnpm exec wrangler secret delete INVITE_EXAMPLE
```

Remove the phone in Fox on the computer to end the pair too. To let in everybody who runs Fox, set
`ACCESS` to `open` in `wrangler.jsonc` and deploy. The daily limits are then the only fence.

To run your own, change `routes` in `wrangler.jsonc` to your domain and enter that address in Fox.

### Alerts for the iPhone app

Off until all four are set. The key is made in Apple's developer account under Keys, with "Apple Push
Notifications service"; limit it to the Fox app.

```sh
npx wrangler secret put APNS_KEY < AuthKey_XXXXXXXXXX.p8
npx wrangler secret put APNS_KEY_ID
npx wrangler secret put APNS_TEAM_ID
npx wrangler secret put APNS_BUNDLE_ID
```

Delete one of them (`npx wrangler secret delete APNS_KEY`) to turn alerts off.

### Suspend self-service access

Keep `ACCESS=invite`. `REGISTRATION=paused` stops new enrollments and lets active leases connect
and renew. `REGISTRATION=off` also suspends registered access. Existing invites continue to work.
Keep all three Durable Object classes and their bindings when deploying either setting.

### Turn it off at once

```sh
npx wrangler deploy --var SERVICE:off
```

New connections are refused, and an open one ends with its next message. The next plain
`npx wrangler deploy` turns it on again, so also change `SERVICE` in `wrangler.jsonc` if it is to stay off.

### See the usage

Cloudflare dashboard: **Workers & Pages > fox-link > Metrics** for requests, **Durable Objects >
fox-link_Room > Metrics** for messages and running time.

### Delete everything

```sh
npx wrangler delete
```

Then look in the dashboard that **Durable Objects** lists no `fox-link` and that the DNS record for
`relay` is gone.

## Limits

Per UTC day, in `src/core/limits.ts`. The totals of connections and messages are also settings in `wrangler.jsonc`.

|                       | Everybody | One invite | One pair | One code | One key | Registered key | One network |
| --------------------- | --------- | ---------- | -------- | -------- | ------- | -------------- | ----------- |
| Connections           | 6,000     | 2,000      | 1,200    | 100      | 1,800   | 200            | 3,000       |
| New pairs or codes    | 500       | 50         | 1        | 1        | 10      | 10             | 20          |
| Ends of unknown pairs | 200       | 50         | 1        | 0        | 10      | 10             | 20          |
| Messages              | 1,000,000 | 300,000    | 200,000  | 1,000    | 300,000 | 100,000        | 500,000     |
| Data                  | 50 GiB    | 15 GiB     | 5 GiB    | 4 MiB    | 10 GiB  | 2 GiB          | 20 GiB      |
| Alerts                | 1,000     | 300        | 200      | 0        | 300     | 100            | 500         |

**Registered key** also covers a browser that its computer vouches for, and that browser also spends from
the row of its computer. For one key, a connection means one line to one other device: coming back to the
same line within ten minutes of losing it is free. So a computer with 20 browsers that loses its network
pays nothing for dialing 20 times again. All tries of a registered key and its browsers together stop at
1,000 a day. The other columns count every try. Such a device may send 50 messages
and 2 MiB a second, and 1,000 messages and 16 MiB at once: at most 4,000 messages and 136 MiB in any minute.
The relay tells it this pace, and it keeps to it by itself.

A network is one IPv4 address or one IPv6 /64. All networks of an IPv6 /48 together get the same amounts
once more, so many /64 do not help. Pairs that are new today can use at most 70% of the
connections, messages, data and alerts for everybody; the rest is kept for pairs from the days before.
A connection reports what it used every 512 messages or 16 MiB and when it closes, so a total can be
passed by that much per open connection. A code's room reports eight times as often.

Also: two connections per pair; 200 messages and 8 MiB a second per connection; 128 KiB per message; at
most 24 MiB that a device was sent and has not shown to have read, or 48 MiB with what its replaced
connections of the last three minutes still hold. Tries a minute and Cloudflare location
(approximate): 60 per network without a valid invite, 120 per invite and network with one. A browser that a computer
vouches for has 60 for its key and network, and all such browsers of a network share 600.
With `ACCESS` set to `open` there is no invite to count by, and everybody shares the 60 per network.

A flood of invalid requests still reaches the Worker. On the free plan it can use up the 100,000
requests a day: the relay then stops until midnight UTC, without a bill. Somebody with a leaked invite and
many networks can do the same with refused connections; take the invite back then. **On the paid plan, set
spending limits for Workers and for Durable Objects first** (dashboard, Billing > Spend Management).
They act with a delay, and Cloudflare does not apply the Durable Objects one to messages on open
connections; the daily total above does that.

## Cost

Read in Cloudflare's documentation on 28 December 2026.

| Cloudflare                  | Free, per day | Paid, per month ($5)                  |
| --------------------------- | ------------- | ------------------------------------- |
| Worker requests             | 100,000       | 10 million, then $0.30 per million    |
| Durable Object requests     | 100,000       | 1 million, then $0.15 per million     |
| Durable Object running time | 13,000 GB-s   | 400,000 GB-s, then $12.50 per million |
| Rows written                | 100,000       | 50 million, then $1 per million       |

20 incoming WebSocket messages count as one request. Outgoing ones, protocol pings and sleeping
connections are free. Data has no price of its own.

Measured here: a small request over the relay takes about 10 messages, and each live update of a chat
takes one. The rest is assumed, for one person with two computers that are never on the same network:

- **Normal day:** 4,000 messages, 20 connections. About 270 Durable Object requests.
- **Heavy day:** 40,000 messages (two hours of live chats). About 2,150 requests.
- Each message keeps the object running for 5 ms.

|                         | Normal     | Heavy     |
| ----------------------- | ---------- | --------- |
| Free plan carries       | 250 people | 25 people |
| 100 people, paid plan   | $5 a month | about $6  |
| 1,000 people, paid plan | about $6   | about $27 |

Cloudflare applies the 20-to-one ratio to incoming WebSocket messages in its request allowance.
Worker requests, Durable Object requests, duration, SQLite operations and storage have separate
account-wide ceilings. Check each on the usage page before raising service limits.

### Cost at the relay traffic limits

An idle phone sends a free ping to the relay, which Cloudflare answers while the relay sleeps. Once a minute
it asks the computer itself. Question and answer pass the relay as about two messages, some 3,000 a day for a
phone that is open all day. That is 3% of its daily amount and about 150 Durable Object requests.

The hard stop is the row **Everybody**: 1,000,000 messages, 6,000 connections and 50 GiB a day. A connection
reports after 512 messages, so in the worst case each of the 6,000 passes the total by that much: about
4.1 million messages a day. On the paid plan, every day of a month at that worst case:

| Part                    | Amount a month   | Over what is included | Price        |
| ----------------------- | ---------------- | --------------------- | ------------ |
| Durable Object requests | 7 million        | 6 million             | $0.90        |
| Running time            | 80,000 GB-s      | none                  | $0           |
| Worker requests         | under 1 million  | none                  | $0           |
| Rows written            | under 10 million | none                  | $0           |
| Subscription            |                  |                       | $5           |
| **Relayed traffic**     |                  |                       | **about $6** |

This estimates accepted relay traffic only. Running time assumes 5 ms per message. Requests the relay refuses and other workloads share the account’s quotas. On Free, exceeding a daily quota causes affected operations to fail until midnight UTC, with no overage charge. Total SQLite storage has a separate 5 GB limit.

**Free reconnects do not raise this.** They still count under **Everybody**, for the pair and for the network,
and each is one Worker request, two or three Durable Object requests and about ten rows written. Registered requests also count toward the per-key and shared [registration limits](registration.md#controls). Fox also waits
longer after each short connection, up to five minutes.

**Refused requests are not in this.** The relay cannot cap them, because Cloudflare counts a request before
the relay sees it. A million that reach a Durable Object cost about $0.45. Only an edge rule and the
spending limits above bound that.

A normal server is the better choice once people send large files or live output through the relay all
day, or once this bill passes the price of a server that is running anyway.

Sources: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
[WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/),
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/),
[Durable Objects spending limits](https://developers.cloudflare.com/durable-objects/platform/spend-management/).

## Tests

```sh
vp run --filter @t3tools/fox-link test
```

They need no account and no internet. `src/worker.test.ts` runs the bundle `wrangler deploy` would
upload in Cloudflare's runtime on this computer, with a fake Apple server.

[Self-service relay access](registration.md) covers enrollment, operating controls and costs.
