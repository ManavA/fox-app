# Terminal host

[`native/terminal-host`](../../native/terminal-host) is a small program that owns PTYs so that they
outlive the server. The server uses it through
[`TerminalHostAdapter`](../../apps/server/src/terminal/TerminalHostAdapter.ts) when the server setting
`terminalHost` is on (**Settings → Maintenance → Keep terminals running when Fox restarts**). The server
reports in the `terminalHost` capability whether the host can run, so that the switch can say why not;
`terminalHostSupport.ts` has to follow the conditions in `peer.rs`. The setting is off by default; `node-pty` stays the only way on Windows and the fallback
everywhere else. The browser protocol does not know which of the two runs a terminal.

## Who owns what

- **The host owns** the PTY, the process, its size, its exit and the output that no server has saved yet.
- **The server owns** the history, titles, viewers and everything a person sees. The host keeps one
  opaque text per terminal (`keep`) that lets the next server recognise it.
- **The server keeps a record** of each such terminal in `terminal-host/terminals`: a random key and a
  digest of that text, but not the text, which holds environment variables.
- **A terminal without `keep` ends with the server that opened it.** Agent programs and one-off
  commands are such terminals: they hold tokens and callbacks of that server.

There is one host per Fox state folder. It holds a lock file and listens on a socket in a folder only
its user can enter. It ends by itself when no server is connected and no terminal runs. The server
copies the binary into the state folder before it starts it, because an update can remove the original
while the host still runs, and an AppImage unmounts on exit. Under systemd it starts in its own scope;
in the service's cgroup a service restart would kill it. It gets only the few variables that starting
it needs, so its environment gives nothing away.

A program starts in a process that enters the folder and looks the program up by itself. On a network
drive that no longer answers, that process hangs and is given up after a few seconds; the host and the
other terminals go on.

## Who may talk to the host

The user id is no protection: a command that an agent runs in a sandbox has the same one, and a sandbox
that allows the network also allows the socket. So the host compares each caller with itself before it
answers anything, and closes the connection of one that is confined in a way it is not itself:

- **Linux:** the user, process and mount namespaces, `NoNewPrivs` and the seccomp mode have to be the
  same. The process is held by the descriptor from `SO_PEERPIDFD`, so another process cannot take over
  its number in between. This needs Linux 6.5. The check is made once, when the connection opens. It
  tells who opened the connection, not who sends each message: a program without a sandbox that hands
  its connection to a sandboxed one lets it in.
- **macOS:** `sandbox_check_by_audit_token` has to say that the peer is in no sandbox. macOS names the
  process that used the connection last, so the host asks again for everything it receives, and closes
  the connection when the answer is another program or none. There is no answer once the other side has
  closed, so a server that stops says `bye` and lets the host close. The last input of a server that is
  killed can be lost there. The function is exported by the system but not documented. Without it the
  host does not start.

The host does not start where this check could not work: on Linux before 6.5, and on Linux when it has
`NoNewPrivs` or a seccomp filter itself. A sandbox that uses only Landlock shows in nothing but
`NoNewPrivs`, so beside such a host it would look the same. This happens when Fox runs in a container
or in a service with `NoNewPrivileges=`. Terminals then run in the server, and its log says why.

Behind that check:

- One server is connected at a time. Callers that do not say hello are few and get five seconds. A
  program of the same user can hold that one place. A new terminal then does not open; it says that
  another program is using the host and offers **Try again**, which first brings back the shells that
  wait in the host. Programs that would end with the server anyway run in the server meanwhile.
- `list` returns random names, sizes and offsets. The kept text, the output, input, size and signals
  need the terminal's key or the connection that opened it.
- The server speaks only to a socket in a folder that belongs to its own user and that no one else can
  enter. It adopts a terminal only when it has a record of it and the kept text matches the digest, and
  never two for the same place. It ends the others, because nobody could see them.
- Broken frames end the connection, on both sides. The server connects again and goes on at the byte
  where it was; a terminal counts as ended only when the host says so or is gone.

**What still gets through.** A program that runs as the person without a sandbox, such as an agent with
full access, can do here what the person can. The key does not stop it: the key is a file, because a
server that was killed has no other place to leave it for the next one, and a sandbox that may read
the home folder can read it too. The check of the caller is what keeps sandboxed programs out. A sandbox
that uses none of the things above, for example only an AppArmor profile, is not recognised.

**The state folder.** The file `end-terminals` and the keys are as safe as Fox's state folder: who can
write there can end the waiting terminals. A limited Codex agent cannot, whatever its project is; see
[Fox's state folder](./21_state-folder.md). Fox gives Claude and ACP agents no sandbox of the system: a
command that they may run can write wherever the person can.

**Compared with `node-pty`.** There is no socket then, so a sandboxed program has nothing to connect to.
A program without a sandbox can reach a shell of `node-pty` as well: it can trace the server, or put
commands into the shell's startup files. The host adds the one door that this section is about.

A server in another container or AppImage sandbox than the one that started the host is refused too. Its
terminals then run in the server, and the log says so.

## When shells end

Shells outlive a server that restarts, updates or crashes. They end when no server comes back:

- The desktop app quits and the person did not choose
  [Keep working](../user/background-service.md#keep-agents-working-after-you-quit-fox). It leaves the
  file `end-terminals` in the host's folder before it stops its server. The server ends the terminals.
  If it is no longer there, the host does: it looks for the file while no server is connected.
- `fox-app uninstall` or `fox-app service uninstall` runs, which is also what **Stop everything** does.
  The command leaves the same file until the hosts are gone. A host that a server uses goes on. When
  the desktop app only moves back to a server of its own, it passes `--keep-terminals`.
- Someone stops a server that they run by hand with `fox-app serve` or `pnpm dev`.

## No gap and no repeat

Every output byte has an offset that starts at zero and never resets.

1. The server appends a mark (an unused OSC with the terminal's random name and an offset) to each write
   of the history file. The mark is in the same file as the text, so a kill between two files cannot make
   them disagree. The offset points before an escape sequence that is still open.
2. After the write it reports the offset as saved, and the host drops output before it. This keeps the
   host small; it does not hold a second copy of the history.
3. A new server cuts the file after its last mark and asks for output from that offset. Replayed
   queries are not answered: the old server may have answered them, and the reply would be typed into
   whatever reads now.

A program cannot print such a mark: the server leaves this OSC out of every history, also when the
setting is off, and once more when it writes. The state inside a mark is percent-encoded, so a mark
never reaches over other text, and one that cannot be read counts as a mark without state.

Rewrites of a marked file must be atomic, and only a finished write may be reported as saved.

## Limits

- Unsaved output is bounded. When it overflows, the oldest part goes through libghostty-vt and the
  server gets the resulting screen plus the kept bytes. The screen exists only from the first lost byte
  on, so a terminal that loses nothing costs no parsing. Without the `screen` feature the server gets
  the kept bytes and says that output is missing.
- The host stops reading a PTY while its fastest reader is behind, as a terminal does. It never waits
  for a slower one, and no longer than a few seconds for one that reads nothing. A reader that falls
  behind the kept output is told which range it missed. Nothing is queued per reader.
- A server that does not read its answers gets no more of them, and its requests wait.
- With no server connected the host never stops reading, so a program is not blocked by an update.

## Versions

The protocol number is part of the socket's name and of the first message. A server that speaks another
protocol starts its own host next to the old one, which keeps its terminals until they end or Fox
quits; the server says so in its log. The file `end-terminals` has to keep its meaning in every version. So keep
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
