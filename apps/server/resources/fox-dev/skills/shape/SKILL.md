---
name: shape
description: Turns a feature or behavior request into an agreed spec. Use before reading the code when asked to add or design a feature and the request leaves choices open, such as limits, storage or who may use it.
---

# Shape

Reach a shared understanding with the user, then write a one-page spec. `plan` slices it and `review` checks the diff against it.

## 0. Anything to shape?

- **The request says everything that matters** (one-line fix, obvious test): skip this skill, work through `fox-dev:build`, and state any choice you made in one line.
- **The whole change fits in a message**: show the change and why, get a yes, and build without a spec or plan.
- **A new standalone tool in one file**, where every gap has an obvious default: build it and list the defaults you chose.
- **Still a vague idea** (no clear user, problem or direction): offer 3 to 5 different directions, each with what it bets on, recommend one, and grill on the one the user picks.
- Otherwise continue. On "skip questions", list reversible defaults and proceed. Resolve requirement conflicts before editing.

## 1. Look facts up yourself

Look up facts before asking. Wait for relevant research already underway. State scope in the user's terms.

With fox-db: `fox map` (0.4.0) shows the modules of a repository you do not know, `fox_memory op=recall q=<topic>` an earlier decision, and `fox_find q=<topic> kind=doc` a spec spread across directories.

## 2. Grill in rounds

If the request and the repo make the reason plain, state it in one line the user can correct. Ask why only when you cannot tell and the answer changes what gets built.

Ask a decision only when its answer changes what gets built and neither the request nor the repo answers it. Ask all such decisions whose prerequisites are settled in one numbered round, each with a recommended answer worded so "yes" accepts it. Decide everything else yourself and add it to the assumptions list. Process choices are always yours.

```
**Q1 - <title>**: <question>
-> Recommended: <answer and one-line reason>
```

If the user did not ask for this conversation, end the first round with the visible behaviour and rules you propose, so one "yes" accepts all of it.

Recompute after each round, and after a yes that brings new facts; unanswered questions keep their numbers. Done when decision-relevant facts are checked, no decision is open and the user confirms your restatement. A decision only someone else can answer goes under Open questions.

Keep a numbered **assumptions list** the user can strike through: platform, data shape, error behaviour, scale, callers.

**Approaches.** Once what they want is settled and more than one way to build it survives, lay out the 2 or 3 real ones with their trade-offs, recommend one and let the user pick.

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

For a change to something already specced, write a delta spec beside the original. If a question is about feel (a state model, a layout), read [LOGIC.md](LOGIC.md) or [UI.md](UI.md), build a throwaway prototype and fold the verdict back in.

Get approval for any decisions the spec adds to what the user accepted. Then call the Skill tool with `fox-dev:plan` (multi-step work) or `fox-dev:build` (one slice).

Derived from: mattpocock-skills grilling, grill-me, grill-with-docs, to-spec, prototype, to-questionnaire; superpowers brainstorming; agent-skills interview-me, idea-refine, spec-driven-development (MIT, see NOTICE.md).
