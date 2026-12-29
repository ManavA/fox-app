# Programs agents leave running

An agent can start a program that outlives its turn, such as a dev server or `watch.py &`. While Fox
writes files in a folder, such a program could swap one of the folders with a link and send the write
somewhere else. So before a rewind with files, a branch switch, a pull, a pull request checkout in the
main folder, and keeping or undoing a race, `FolderPrograms.prepare` looks for them.

It skips folders where every agent had full access: those agents can write everywhere anyway.

## Which programs count

`process/agentPrograms.ts` lists only programs it can tie to the session of one chat. It misses a
program rather than name one of the person's.

| Computer                | What ties a program to a chat                                                     |
| ----------------------- | --------------------------------------------------------------------------------- |
| Linux with systemd      | The agent's scope. Its environment, folder and parent do not matter.              |
| A shared Codex process  | The scope, and `T3CODE_THREAD_ID` on the topmost program of the chain that has it |
| macOS, Linux without it | A parent that Fox started for the chat, or `T3CODE_THREAD_ID` as above            |
| Windows                 | Nothing; Fox does not look                                                        |

The agent itself and the helpers it needs, such as MCP servers, are left out. Claude, Codex and Cursor
mark the commands they run, so a program with the chat's id but without that mark is a helper. Every
program below another agent counts.

Fox reads which scope a process is in from the process itself, not from the scope's folder: an agent may
write in that folder, and could close it to every reader. Fox knows its own sleeper in a scope by its pid.

`SHARED_DAEMONS` names daemons that the first command starts and then everyone on the computer uses, such
as `gpg-agent`, `ssh-agent` and the tmux server. They are never listed, by the file they run. Any other
program an agent started first, such as a shell in a terminal that the agent opened, is listed, and the
person may be using it by now. So the question says that.

A program then counts for a folder when its chat works there: in the chat's worktree or project folder,
or a folder that one of its sessions got. A folder above or below counts too, but a worktree inside the
folder is a checkout of its own.

## Nothing ends without a click

1. The server refuses with every program: pid, start time, name, command, chat and since when.
2. The app shows them all. A sandboxed command is one row; its launchers (`bwrap`, `codex-linux-sandbox`)
   go along in `launchers`. The answer holds the pid and start time of exactly those programs.
3. The server ends only those: SIGTERM, then SIGKILL after two seconds. It compares the start time right
   before each signal, so a new process with an old pid is safe.
4. If another program is there, the server refuses again with the new list.

Only a person's app may send an answer. A paired computer, an agent and a script get an error. When the
look itself fails, the list is empty and the answer can be `withoutLook`. That answer counts only while the
look fails.

A rewind looks at the start, right before the provider forgets the later messages, and once more before it
writes files. If a program starts between the last two, the refusal says that the agent has forgotten the
messages but no files were undone. The next rewind finishes both.

A chat whose agent works in the folder blocks all of this, except the chat that is being rewound.

Pulls and branch updates that Fox starts by itself never ask. They wait for the next time.

## What this does not catch

- A program that left the scope: through `systemd-run --user`, a D-Bus service or Chrome, which moves
  itself.
- Without scopes: a program that emptied its environment and whose parent has ended. On macOS also an
  Apple tool such as `/bin/sleep` whose parent has ended, because macOS hides its environment. A script
  that an Apple shell runs (`/bin/sh`, `bash` or `zsh`) is missed in the same way, tested.
- In a shared Codex process: a program that emptied its environment, once no marked parent is left.
- A daemon from `SHARED_DAEMONS`, or a program that an agent runs from a file with such a name.
- A program that poses as a helper of its agent: started directly by the agent, with the chat's id and
  without the agent's mark.
- A chat in another worktree of the same repository.
- Anything on Windows.
- A program that starts after the look and before the write ends.
