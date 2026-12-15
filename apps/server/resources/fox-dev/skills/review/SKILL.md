---
name: review
description: Review a diff, branch or PR against the spec and repo standards. Handle review feedback.
---

# Review

This skill checks Spec, Standards and Blast radius. The line-level bug hunt belongs to the built-in `/code-review`.

## Reviewing a change

1. **Pin the range.** Use the base the user gave, else the merge-base with the default branch, and say so. Capture `git diff <base>...HEAD` and `git log <base>..HEAD --oneline`; check the diff is non-empty. If the working tree is dirty, say so: uncommitted changes are outside `<base>...HEAD`.
2. **Gather inputs.** Spec: a path the user gave, issue refs in commits, or a spec/plan under `docs/`; else "no spec". Standards: search the repo for every file that documents how code should be written (CLAUDE.md, AGENTS.md, CONTRIBUTING, CODING_STANDARDS, style guides under `docs/`), plus lint and format config and [axes.md](axes.md). Blast radius: callers and consumers of every changed public symbol, config key, schema, flag or format.
   Review the pinned diff first. For a public interface with unknown consumers, use `fox_graph target=<symbol> rel=impact` and check the relevant call sites against the pinned range. Use `fox_find` only for ambiguous names. Check deleted code and non-code consumers with git and repo search.
3. **Dispatch two `fox-dev:reviewer` agents in one message**, each with a fresh context window, giving each the diff command, commits and inputs, never your conclusions:
   - **Spec**: missing or partial requirements, scope creep, requirements implemented wrongly, quoting the spec line.
   - **Standards and blast radius**: breaches of documented rules (file and rule), smells as judgement calls, affected callers or docs not updated, tests that skip the public seam or pass without the change.

   Each returns `path:line - severity - issue - fix` under 400 words. Severities: Critical, Required, Optional, Nit. For sensitive diffs add [security.md](security.md), [performance.md](performance.md) or [a11y.md](a11y.md). Run both in the foreground and wait for both reports before step 4.

4. **Report** `## Spec` and `## Standards and blast radius` separately, then one line with the worst issue per axis. Tell the user to run `/code-review` on the same range for bugs.

Before an irreversible step (migration, deletion, public API change), have one fresh reviewer argue against it with only the artifact and the requirement.

## Receiving feedback

Read all of it first. Check each item against the code; push back with a cited reason when it is wrong. Trace impact before editing each affected contract using the same lookup above. Fix Critical, then Required, with a test where behaviour changes, and re-run the suite. Reply with what changed or why not.

Derived from: mattpocock-skills code-review; superpowers requesting-code-review, receiving-code-review; agent-skills code-review-and-quality, code-simplification, doubt-driven-development, security-and-hardening, references/security-checklist, performance-checklist, accessibility-checklist (MIT, see NOTICE.md).
