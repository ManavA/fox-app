# Debugging techniques

## Root-cause tracing

From the line that produced the symptom, walk up one frame at a time with the actual values until the first place the value was wrong (often a default, an empty string, a test fixture or an environment variable). Fix at that source.

When you cannot walk the chain by reading, add a stack capture at the failure point (`new Error().stack`, `traceback.print_stack()`, `std::backtrace`) that also logs the suspect values, run the loop, and read upward. To find which test pollutes shared state, bisect the test list: run halves until one test reproduces it.

## Condition-based waiting

In a flaky test, replace the sleep with a poll for the condition you care about: poll at a short interval, fail with a message naming the condition, and keep a hard timeout. Keep a fixed delay only when timing itself is under test (debounce, throttle), and comment why.

## Bisect

Keep the repro available at each revision. In `git bisect run`, exit 0 for good and 125 for build failures or missing tests. Mark bad only when the symptom reproduces. Check both endpoints first.

## Performance work

1. **Measure** a baseline with real data: a profiler, timing harness, query plan (`EXPLAIN ANALYZE`) or Lighthouse run, several times so you know the run-to-run noise. For a regression, bisect between a fast and a slow known state.
2. **Find the bottleneck** in the profile, not by guessing. If every endpoint slows at once, suspect connection-pool waits. For the other usual causes see [performance.md](../review/performance.md).
3. **Fix one thing per measurement.**
4. **Re-measure the same way** (same command, conditions and budget) and decide strictly: past the noise with tests green, keep it and put before and after numbers in the commit; inside the noise, worse, or faster but a test went red, revert it. A win that drops work the product needs is a regression.
5. **Log each attempt** with its result and verdict.
6. **Guard** the metric users feel with a budget check in CI (compare a median, not one run) or a monitor, and re-baseline when it fires.
