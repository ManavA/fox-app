---
name: terminals
description: Start, watch, and interact with programs in Fox terminals from the shell.
---

In a Full access Fox terminal, use `fox-app terminal whoami` to see your thread and terminal IDs. `fox-app terminal list` lists terminals in your thread.

Start another program with `fox-app terminal open --split right -- PROGRAM ARG` and save its printed ID. Use `fox-app terminal send ID "task" --enter` once the program is ready. Wait with `fox-app terminal wait ID --for needs-you,done,failed`, then read with `fox-app terminal read ID --lines 30`. Wait exits 2 on timeout and 3 when the terminal ends before a match. Every subcommand accepts `--json`.
