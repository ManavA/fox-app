# Performance checklist (on demand)

Measure first: a baseline from a profiler, timing harness, query plan or Lighthouse run, before and after the change.

## Backend

- No N+1 queries; queries use indexes (check the plan); result sets paginated or bounded, with a unique tie-breaker in the sort so rows do not repeat or vanish between pages.
- No unbounded loads into memory; stream large inputs.
- Cache expensive pure work with clear invalidation. Use `no-store` for sensitive responses and `private` for cacheable viewer-specific responses. Include all inputs in cache keys and batch repeated calls.
- Save background jobs before answering. Test that a fresh worker completes the original job after restart, before retrying the request.
- Timeouts on every outbound call; connection pools sized.

## Frontend

- Core Web Vitals targets: LCP under 2.5 s, INP under 200 ms, CLS under 0.1.
- Images in modern formats, responsively sized, with width and height; below-the-fold lazy; the LCP image not lazy and high priority.
- Initial JS bundle small (around 200 KB gzipped); routes and heavy features code-split; no blocking scripts in `<head>`.
- Split long work into chunks under 50 ms and yield between chunks.
- Critical CSS inlined; fonts limited, WOFF2, preloaded when on the LCP path, `font-display: swap`.

Condensed from agent-skills references/performance-checklist.md (MIT, see NOTICE.md).
