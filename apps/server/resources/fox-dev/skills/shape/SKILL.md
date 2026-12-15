---
name: shape
description: Turn a feature or behavior request into an agreed spec before exploring or editing code.
---

# Shape

Reach a shared understanding with the user, then write a one-page spec. `plan` slices it and `review` checks the diff against it.

## 0. Anything to shape?

- **The request says everything that matters** (one-line fix, obvious test): skip this skill, work through `fox-dev:build`, and state any choice you made in one line.
- **Still a vague idea** (no clear user, problem or direction): offer 3 to 5 different directions, each with what it bets on, recommend one, and grill on the one the user picks.
- Otherwise continue. On "skip questions", list your significant assumptions and proceed.

## 1. Look facts up yourself

Start from the conversation and known specs. If an earlier decision is missing, try `fox_memory op=recall q=<topic>`. For a spec spread across several directories, try `fox_find q=<topic> kind=doc` and read the relevant sections.

Facts are your job; decisions are the user's. Read the code, docs, ADRs, git history and prior specs before asking anything.

## 2. Grill in rounds

If the user has not said why they want it, ask that first, alone, as an open question with no recommended answer. Guessing the reason does not count.

Ask a decision only when its answer changes what gets built and neither the request nor the repo answers it. Ask all such decisions whose prerequisites are settled in one numbered round, each with a recommended answer worded so "yes" accepts it. Decide everything else yourself and add it to the assumptions list. Process choices (where the spec goes, whether to read further, how to show something) are always yours: make them and say so.

```
**Q1 - <title>**: <question>
-> Recommended: <answer and one-line reason>
```

Recompute after each round. Done when no decision is open and the user confirms your restatement. A decision only someone else can answer goes under Open questions.

Keep a numbered **assumptions list** the user can strike through: platform, data shape, error behaviour, scale, callers.

**Approaches.** Once what they want is settled and more than one way to build it survives, lay out the 2 or 3 real ones in a round of their own: each grounded in what the repo does today, with its trade-off. Recommend one and let the user pick. If only one way fits, say so and why the others fail.

## 3. Write the spec

Save where the repo keeps docs, else `docs/specs/YYYY-MM-DD-<slug>.md`:

```markdown
# <Feature>

**Objective:** what changes for whom, and why.
**Non-goals:**
**Acceptance criteria:** numbered, observable, testable.
**Test seams:** the public interfaces the tests will drive (prefer existing ones), each with one line on what it catches and what it misses.
**Commands:** build, test, lint, run, copied from the repo.
**Global constraints:** version floors, naming, compatibility, project rules.
**Approaches / Decisions / Open questions / Assumptions:**
```

For a change to something already specced, write a delta spec beside the original. If a question is about feel (a state model, a layout), build a throwaway prototype ([LOGIC.md](LOGIC.md), [UI.md](UI.md)) and fold the verdict back in.

Done when the user approves the written spec. Then call the Skill tool with `fox-dev:plan` (multi-step work) or `fox-dev:build` (one slice).

Derived from: mattpocock-skills grilling, grill-me, grill-with-docs, to-spec, prototype, to-questionnaire; superpowers brainstorming; agent-skills interview-me, idea-refine, spec-driven-development (MIT, see NOTICE.md).
