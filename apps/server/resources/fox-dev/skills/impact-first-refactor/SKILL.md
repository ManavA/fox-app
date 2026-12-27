---
name: impact-first-refactor
description: Lists the callers of a function or method before its signature changes and checks each one afterward with fox-db.
---

# Impact-first refactor

1. Before editing, resolve the intended definition with `fox find <name>`. Use its handle if the name is ambiguous. Run `fox code <symbol> --rel impact --fresh` for the affected paths and `fox code <symbol> --rel callers --fresh` for direct callers. Follow continuation cursors until both queries are exhausted.
2. Open the results and list every call site as `path:line`, including multiple calls in one function. Use `--rel refs` and repository search to cover aliases, callbacks, re-exports, tests and unindexed code. Trace wrappers whose own contracts must change. If fox-db is unavailable or incomplete, fill the gaps with repository search and report anything you cannot resolve, such as consumers outside the checkout.
3. Change the signature and reconcile each listed site. Keep any compatibility paths the task requires and verify that they still work.
4. Run `fox check` from the repository root while the diff is pending. Investigate reported callers, fix confirmed misses and rerun after edits. Run the type check and `fox tests diff --run` (fox-db 0.4.0; otherwise the tests that cover the changed code) once, after the last edit. Read the output to confirm fox-db recognized the signature change. If `fox check` cannot run or misses the changed definition, inspect the pending diff against the caller inventory and report the limitation. Report the commands and results, including any unresolved callers.
