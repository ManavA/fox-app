# Self-service relay access

The deployed setting is `REGISTRATION=off`. A self-hosted relay can opt in by setting
`REGISTRATION=on`. Keep `ACCESS=invite` if the relay should require either existing
access or a registered key. `ACCESS=open` already admits any valid relay claim.

`POST /v1/register` accepts a timed proof signed with the device's existing P-256
key. The signature binds the claim to the relay host and the registration action,
and the relay grants access to that key for 30 UTC days, including the day of
registration. The device receives HTTP 200 with its lease expiration time. A
separate signed claim still authorizes each relay action. The relay forwards the paired devices' TLS traffic
as before. The paired devices decide which peer certificates to trust.

When a paired computer's normal relay connection is refused and it has no invite
configured, Fox asks to register its key. A successful connection also reports
the lease. A restarted computer learns its existing lease this way and renews
during its final three days.

Only a device holding the private key can produce new proofs. The proof must be
within five minutes of the relay clock and on the same UTC day. Repeated valid proofs
for one key on that day yield the same result and use one accepted registration.
A browser does not register. The computer that showed it the code vouches for it, see
[README.md](README.md), so a phone also works with `REGISTRATION=off`.
The endpoint accepts eligible keys from any platform or operator. A bot can
generate its own keys and networks can share a quota.

## Controls

- `REGISTRATION=paused` stops new enrollments. Active keys can still connect and
  renew. An expired key needs enrollment again.
- `REGISTRATION=off` refuses registration and access through registered keys. Once
  the setting takes effect, a room closes a registered connection when a frame
  arrives or when another device joins. Existing access continues under
  `ACCESS`. Keys within their lease recover access if registration returns.
- `SERVICE=off` stops admissions and closes active relay connections when they
  next send a frame. Use this for an incident affecting the whole relay.
- `DAILY_REGISTRATIONS` defaults to 100 and
  `DAILY_REGISTRATIONS_PER_NETWORK` defaults to 5. A value of 0 blocks new
  daily grants within that scope. Renewals of a live lease have counts of their own, ten times as
  large, so new keys cannot keep a device from renewing.
  IPv6 uses a /64 and IPv4 uses the address from Cloudflare.
  `DAILY_REGISTRATIONS_PER_SITE` defaults to 10 and counts all networks of an
  IPv6 /48 together. A separate edge limiter allows 10 registration attempts
  per IPv4 address or /48 per minute per location.

The registration object applies the key, network and global limits together in
one transaction. Accepted grants have a hard UTC-day ceiling across locations.
A separate admission budget allows 600 registered requests per key, 600 per
network, 600 per /48 and 5,000 for the service per UTC day. Keys that enrolled
today share at most 70% of the 5,000, so a flood of new keys cannot lock out the
others. It counts valid signed requests from registered devices before room
decisions. A 429 reports when the admission or grant limit resets.

A registered device is limited over time and not per connection: at most 4,000
messages and 136 MiB in any minute, and 100,000 messages, 2 GiB and 200
lines to other devices per UTC day. A return to the same line within ten minutes is free. An open, idle phone uses about 3,000 messages a day.
A connection stays open over midnight and ends with its lease. The shared relay
budgets apply on top and can stop traffic sooner. [README.md](README.md) has all
limits and the highest possible cost. Monitor Worker requests, Durable Object
requests and duration, and refusal rates. The edge limiter and accepted-grant
ceiling limit different things. A distributed flood can still consume requests
with denials and device lookups. Disable registration if that traffic threatens
the account's relay budget.

Registration storage holds device key hashes and UTC grant and expiration times.
Network counts use a new random salt each day, and the daily alarm removes old
counts, salts and expired grants. Worker logs are disabled in the checked-in
configuration. Cloudflare receives request metadata and the relay can see public
keys, connection timing and encrypted traffic sizes.

## Threats and responses

| Threat                                                         | Control                                                                                                                                              | Operator response                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| A captured proof is replayed or presented to another relay.    | The relay host and action are signed, the time must be current, and a key gets one accepted grant per UTC day.                                       | Inspect unexpected grant and refusal rates.                                                                              |
| A bot generates keys or spreads attempts across many networks. | Per-network edge throttling comes before verification. The registration object enforces hard daily ceilings on accepted grants across all locations. | Use `paused` to contain new grants or `off` to suspend registered access. Check account-wide request use during a flood. |
| A shared public address reaches its grant limit.               | Clients honor the UTC reset time and renew only in the last three days of their lease.                                                               | Check whether many devices share the address before adjusting its cap.                                                   |
| The account approaches relay traffic limits.                   | Room, key, network and service traffic limits still apply after a key is registered.                                                                 | Set `SERVICE=off` if the incident affects the whole relay.                                                               |
| A relay observes or tampers with traffic.                      | Paired devices authenticate each other over TLS inside the relay stream. The relay sees connection metadata.                                         | Keep Worker logs disabled unless investigating an incident.                                                              |

## Cost

Cloudflare's free plan includes 100,000 Worker requests per day and a separate
100,000 Durable Object requests per day. Its SQLite allowance includes 5 million
rows read, 100,000 rows written and 13,000 GB-seconds of Durable Object duration
per day. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

At the default caps, up to 100 new grants and 1,000 renewals can write four SQLite rows each per day,
plus a daily salt and cleanup and alarm bookkeeping. New grants can create 3,000 leases in a
30-day window. Renewal can keep earlier leases active beyond that window. A registration
requests one Durable Object call after signature verification. In invite mode
with registration enabled, opening or acting on a room with an enrolled key
and no valid invite adds one admission call and up to four SQLite counter
writes. Relay frames need no registration database calls.

On Workers Paid, the subscription starts at $5/month and includes 10 million
Worker requests and 1 million Durable Object requests per month. Over those
request allowances, another million of each costs $0.30 and $0.15 respectively,
before CPU, object duration and storage usage. For example, 100 registrations
and 5,000 registered admissions daily over 30 days account for 153,000
registration-object calls if each reaches the object once. Rejected calls,
HTTP actions, retries and other account traffic can raise actual usage.
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

### Example for 1,000 daily users

This estimate assumes 1,000 established pairs with 2,000 device keys, one
connection per device per day, and 100 relayed frames per pair at 8 KiB each.
That is 100,000 frames and about 0.76 GiB per day. Enrolling 2,000 keys at
100 grants per day takes at least 20 days. If renewals are spread evenly
over 27 days, about 74 renewals happen per day. They do not take from the 100
daily grants for new keys. Each network also needs to stay within its
five-grant daily limit.

Budget up to 5,000 Worker requests, 15,000 billed Durable Object requests,
36,000 SQLite row writes and 6,250 GB-seconds of object duration per day for
this workload. The duration estimate assumes up to 50,000 active object
seconds at 0.125 GB per object. The request estimate includes registration
and lookup calls, room connections, budget reports and incoming WebSocket
messages billed at 20 to one. These are planning allowances, with no
production measurements behind them. Check actual totals in Cloudflare
before raising limits.
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

On Workers Free, these allowances fit the daily caps and estimate to
**$0/month** if the account's other workloads leave enough capacity. Over
30 days on Workers Paid, they amount to 150,000 Worker requests, 450,000
Durable Object requests, 1,080,000 row writes and 187,500 GB-seconds. At an
assumed average 2 ms CPU time per Worker request, that is 300,000 CPU
milliseconds. With SQLite reads and storage inside the included allowances,
the estimate is **$5/month** ($5 subscription + $0 estimated overage).
Concurrent sessions, longer or busier sessions, retries and other account
traffic can increase the bill.
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
