# Terminal host

[`native/terminal-host`](../../native/terminal-host) is a small program that owns PTYs so that they
outlive the server. The server uses it through
[`TerminalHostAdapter`](../../apps/server/src/terminal/TerminalHostAdapter.ts) when the server setting
`terminalHost` is on. It is off by default; `node-pty` stays the only way on Windows and the fallback
everywhere else. The browser protocol does not know which of the two runs a terminal.

## Who owns what

- **The host owns** the PTY, the process, its size, its exit and the output that no server has saved yet.
- **The server owns** the history, titles, viewers and everything a person sees. The host keeps one
  opaque text per terminal (`keep`) that lets the next server recognise it.
- **A terminal without `keep` ends with the server that opened it.** Agent programs and one-off
  commands are such terminals: they hold tokens and callbacks of that server.

There is one host per Fox state folder. It holds a lock file, listens on a socket in a folder only its
user can enter, and checks the user id of every caller. It ends by itself when no server is connected
and no terminal runs. The server copies the binary into the state folder before it starts it, because
an update can remove the original while the host still runs, and an AppImage unmounts on exit. Under
systemd it starts in its own scope; in the service's cgroup a service restart would kill it.

## When shells end

Shells outlive a server that restarts, updates or crashes. They end when no server comes back:

- The desktop app quits and the person did not choose
  [Keep working](../user/background-service.md#keep-agents-working-after-you-quit-fox). It leaves the
  file `end-terminals` in the host's folder before it stops its server.
- The background service is removed, which is also what **Stop everything** does. The command asks the
  host to end its terminals. When the desktop app only moves back to a server of its own, it passes
  `--keep-terminals`.
- Someone stops a server that they run by hand with `fox-app serve` or `pnpm dev`.

## No gap and no repeat

Every output byte has an offset that starts at zero and never resets.

1. The server appends a mark (an unused OSC with the host's terminal id and an offset) to each write of
   the history file. The mark is in the same file as the text, so a kill between two files cannot make
   them disagree. The offset points before an escape sequence that is still open.
2. After the write it reports the offset as saved, and the host drops output before it. This keeps the
   host small; it does not hold a second copy of the history.
3. A new server cuts the file after its last mark and asks for output from that offset. Replayed
   queries are not answered: the old server may have answered them, and the reply would be typed into
   whatever reads now.

Rewrites of a marked file must be atomic, and only a finished write may be reported as saved.

## Limits

- Unsaved output is bounded. When it overflows, the oldest part goes through libghostty-vt and the
  server gets the resulting screen plus the kept bytes. The screen exists only from the first lost byte
  on, so a terminal that loses nothing costs no parsing. Without the `screen` feature the server gets
  the kept bytes and says that output is missing.
- The host stops reading a PTY while its fastest reader is behind, as a terminal does. It never waits
  for a slower one, and no longer than a few seconds for one that reads nothing. A reader that falls
  behind the kept output is told which range it missed. Nothing is queued per reader.
- With no server connected the host never stops reading, so a program is not blocked by an update.

## Versions

The protocol number is part of the socket's name and of the first message. A server that speaks another
protocol starts its own host next to the old one, which keeps its terminals until they end. So keep
protocol changes rare: they hide running terminals. Adding an optional field does not need one.

## What it costs and gains

`node native/terminal-host/bench.mjs` puts the same load on the host and on `node-pty` and prints both.
Node spends about half the processor time on output that comes from the host, or less. Throughput and
the time until a typed key comes back are about the same. The host does not make the server smaller:
the history stays there. The reason to use it is that terminals outlive the server.

A key typed beside a flooding terminal waits until the host has read its share of the flood, so that
share (`READ_TURN`) decides the delay. One connection per terminal changes nothing about it.

Output is kept in blocks that are mapped from the system and unmapped as soon as they are empty. A
buffer from the allocator grew to over 200 MiB on macOS after a flood, because macOS counts memory that
the allocator keeps for reuse.
