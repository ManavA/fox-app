---
name: design
description: Designs module interfaces and seams. Use for testability, ADRs and glossary terms.
---

# Design

Design **deep modules**: a lot of behaviour behind a small interface, placed at a clean seam, testable through that interface. This skill is a reference to consult, not a session to run. Use its terms exactly.

## Vocabulary

- **Module**: anything with an interface and an implementation, at any scale (function, class, package, service slice).
- **Interface**: everything a caller must know to use the module correctly: signature, invariants, ordering, error modes, configuration, performance. Wider than the type signature.
- **Depth**: behaviour a caller or test can exercise per unit of interface it must learn. Deep = small interface, much behaviour. Shallow = interface nearly as complex as the body.
- **Seam**: the place where you can change behaviour without editing that place; where the interface lives. Choosing it is its own decision.
- **Adapter**: a concrete thing that satisfies an interface at a seam (Postgres repo, in-memory fake).
- **Leverage**: what callers gain from depth. **Locality**: what maintainers gain: change and bugs concentrate in one place.
- **Contract**: the interface as callers actually rely on it. By **Hyrum's law**, every observable behaviour becomes part of it once there are enough callers.

## Checks

1. **Deletion test.** Imagine deleting the module. If complexity vanishes, it was a pass-through. If it reappears across N callers, it earns its keep.
2. **Interface is the test surface.** Tests and callers cross the same seam. Wanting to test past the interface means the module is the wrong shape.
3. **One adapter is a hypothetical seam; two adapters make a real one.** Add a port only when something varies across it (usually production plus test).
4. **Classify each dependency** before deepening; the class decides how the module is tested. See [DEEPENING.md](DEEPENING.md).
5. **Contract first.** Write the interface, its error semantics and an example call before the body. Validate input at the boundary, once.
6. **Prefer addition over modification** for anything with callers you do not control.
7. **Testable by default.** Accept dependencies instead of constructing them, and return results instead of side effects where you can. Once the deep interface has tests, delete the tests on the shallow pieces it absorbed.

## Design it twice

When the interface shape is genuinely open and the module has real leverage, produce 3 radically different interfaces before choosing. Compare them and recommend one. Recipe in [DEEPENING.md](DEEPENING.md).

## Finding deepening opportunities

Scope first. Look where the code changed recently (`git log --oneline`, hot files) or where the user points. Note friction: one concept spread across many small modules, shallow wrappers, tests that mock internals, one change touching many files.

Present each candidate as: files, problem, proposed deepening (in plain words, no interface yet), benefits in terms of locality, leverage and tests, and a strength (strong, worth exploring, speculative). End with the one you would do first. Raise a candidate that contradicts an ADR only when the friction is real enough to reopen it, and say so. Let the user pick, then grill the chosen one with `fox-dev:shape`. If the user rejects a candidate for a lasting reason, offer an ADR.

## Recording decisions

- **ADR** only when all three hold: hard to reverse, surprising to a reader without the context, and the result of a real trade-off between alternatives. Follow the repo's existing ADR convention; else `docs/adr/NNNN-<slug>.md` with Status, Context, Decision, Alternatives considered, Consequences. ADRs are append-only; supersede rather than edit. The superseding ADR lists the old approach under Alternatives considered with why it was dropped, and the old ADR's Status names its successor.
- **Glossary term** when a word is ambiguous or overloaded in the domain. Add it to the repo's `GLOSSARY.md` if one exists; create one only when the user wants it. A glossary holds meanings only: no implementation detail, no decisions. When a definition mentions another glossary term, bold it and let the sentence say how the two relate.
- Read existing ADRs and glossary before proposing a design, and do not re-open a recorded decision without saying so.

## Sharpening the domain language

When the conversation is about what the domain's words mean, work the model actively:

- **Challenge conflicts**: "the glossary says a cancellation is X, you seem to mean Y; which is it?"
- **Sharpen fuzzy words**: "account" could be the Customer or the User; propose one precise term for each.
- **Qualify generic nouns** (action, event, status, type) that would mean two things in one context with the owning concept (Message Action). Keep the shorter name where context makes it clear.
- **Probe with scenarios**: invent concrete edge cases that force a boundary between two concepts.
- **Cross-check the code**: when the user says how something works, check the code agrees and raise any contradiction.

## With fox-db

- `fox_graph target=<symbol> rel=callers` lists the consumers of a shared interface; `rel=impact` follows the change through them. Verify the important edges in source, and trace a dynamic call from its registration site.
- `fox why <symbol>` (0.4.0) shows the commits and decisions behind a module before you reshape or remove it.

Without it, use repository search, `git log` and `git blame`. A local decision needs neither.

Derived from: mattpocock-skills codebase-design, improve-codebase-architecture, domain-modeling; superpowers writing-plans (file structure); agent-skills api-and-interface-design, documentation-and-adrs (MIT, see NOTICE.md).
