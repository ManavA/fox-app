---
name: write-for-agents
description: Writes and edits skills, AGENTS.md, CLAUDE.md and subagent briefs.
---

# Write for agents

The same levers apply to a skill, a CLAUDE.md or AGENTS.md, and a subagent brief: the goal is that the agent takes the same **process** every run.

## Pointers and the two loads

A **context pointer** is a line in context that names out-of-context material and the condition for reaching it. Its wording, not its target, decides when the agent reaches it. A skill description is one.

- **Context load**: always-loaded text (descriptions, CLAUDE.md) costs tokens and attention every turn. Prune it hardest.
- **Cognitive load**: what the human must remember (user-invoked skills, files with no pointer). Spend it only where human judgement matters.

## Descriptions (for skills)

- Front-load a **leading word**: a compact concept the model already knows (_tracer bullet_, _red_, _frontier_).
- Name the triggers: the phrases users actually type and the situations, **one trigger per distinct branch**. Synonyms for one branch are one branch.
- Say what the skill does and when it applies, in the third person. Leave out the steps: a description that summarises the workflow gets followed instead of the body.
- State the trigger plainly. Pressure to fire early ("before anything else", "even when it looks simple") makes current models overtrigger.
- Codex CLI (0.176.0 and later) shows the model only names by default, so give the skill a name that says the task.
- Keep it under about 300 characters. Make a skill **user-invoked** (`disable-model-invocation: true`) when only a human ever starts it; it then costs no context load.

## Body structure

- **Steps** (ordered actions) and **reference** (rules, facts) can mix. Put what every branch needs in the file; push what only some branches need into a sibling file behind a pointer (**progressive disclosure**). Aim for under about 120 lines. After a compaction Claude Code re-attaches only the first 5,000 tokens of an invoked skill, so keep SKILL.md well under that and put caps and limits a long run depends on in a sibling file the step re-reads from disk.
- **Co-locate**: a concept's definition, rules and caveats under one heading.
- Every step ends on a **completion criterion** that is checkable ("every caller accounted for", not "check callers"). Vague bounds invite premature completion.
- Call other skills explicitly: "Call the Skill tool with `<plugin>:<skill>`", not a prose mention.
- **Split** a sequence only across a real context boundary (a handoff or a subagent). Split off a model-invoked skill only for a distinct trigger or when another skill must reach it, since its description is paid every turn.

## Wording

- **State the positive target** ("write one-line comments"). A prohibition drags the banned behaviour into context; use one only as a hard guardrail, paired with the positive.
- **Single source of truth**: each meaning in one place. Do not restate what the environment already says (package scripts, config, `--help`); cache only what looking cannot find (unwritten conventions, reasons, gotchas).
- Hunt **no-ops**: a sentence the model obeys by default changes nothing. Delete the whole sentence. That includes telling the model to verify its own work or to delegate by default: current models do the first unasked, and the second multiplies cost.

## Agent briefs

A brief is the subagent's only context. State the goal, what is already ruled out, pointers to files and docs (not pasted dumps), a narrow scope, and the exact shape and rough length of what to return. Give reviewers the code, never your conclusion.

A skill that dispatches a subagent says to start it with a fresh context window; some harnesses (Codex) fork the parent conversation by default.

## Test it

Write it test-first, like code: before editing, run the target prompt without the change and watch the agent fail in the way you want to fix. After editing, run it again. Keep **must-fire** and **must-not-fire** prompt pairs for each skill; see [evals.md](evals.md).

Done when the must-fire prompts trigger it, the must-not-fire prompts do not, and the behaviour the skill promises shows in the transcripts.

Anthropic's skill-authoring guidance: https://code.claude.com/docs/en/skills

Derived from: mattpocock-skills writing-for-agents, SKILL-MECHANICS; superpowers writing-skills; agent-skills docs/skill-anatomy, evals (MIT, see NOTICE.md).
