# Security checklist (on demand)

- **Threat model**: trust boundaries mapped (requests, uploads, webhooks, third-party APIs, LLM output, files other processes write); assets named (credentials, personal data, payments, admin actions).
- **Secrets**: none in code, tests, logs or error messages; `.env` and key files ignored.
- **Authentication**: passwords hashed with argon2, scrypt or bcrypt; session cookies httpOnly, secure, sameSite; a new session ID at login and at any change of privilege (an ID planted before login would otherwise stay valid); sessions expire; login rate-limited; reset tokens short-lived and single-use.
- **Authorization**: every protected route checks identity, and every resource access checks ownership or role (no IDOR); admin paths check admin; tokens validated (signature, expiry, issuer); keys scoped to least privilege; idempotency keys and stored responses unique per account, since clients can choose the same key. Keep uncertain outcomes pending reconciliation.
- **Input**: validated at the boundary with allowlists; lengths and ranges bounded; formats parsed with real libraries; uploads capped in size, with the type detected from the content and allowlisted. Serve with that type and `nosniff`; updates take an allowlist of fields, never the raw request body (a caller could set the owner or role).
- **Injection**: parameterised queries only; no shell strings built from input; output encoded for its context (HTML, URL, SQL, shell); no `eval` of untrusted data.
- **Transport and headers**: HTTPS; CSP, HSTS, X-Content-Type-Options; CORS restricted to known origins, never `*` with credentials.
- **Data**: sensitive fields encrypted at rest where required; minimum data kept; personal data out of logs.
- **Dependencies**: lockfile committed; audit run; no unmaintained or typo-squatted packages.
- **LLM features**: model output treated as untrusted input; tool permissions minimal; prompt injection considered for any text the model reads from users or the web; no secrets in prompts.
- **Server-side fetches (SSRF)**: any URL a user influences (webhooks, imports, image proxies, link previews) has its scheme and host allowlisted, every resolved address checked against private, loopback, link-local and reserved ranges (IPv4 and IPv6), and redirects refused. A check before the fetch is not enough: the client resolves DNS again, so a short-TTL record can rebind to an internal address. Connect only to the validated address (pinned IP or a filtering transport), keep the original hostname for Host, SNI and certificate checks, and apply the same policy to retries and fallback connections.
- **Deletes and overwrites on computed paths**: the resolved target (symlinks followed) sits under an allowlisted root (resolved the same way), at least one level below it, with ownership checked before the operation; on refusal, log and stop rather than fall back to a broader path.
- **Rate limits**: general limits on the API, strict ones on auth endpoints; with more than one process serving, the counter lives in a shared store. Behind a proxy, key on the client address from trusted proxies only; the proxy's own address puts all users on one counter, and trusting every `X-Forwarded-For` lets a client pick its own. Count an IPv6 client by its prefix (/64 or wider), because it can change address freely.
- **Errors**: generic messages to clients, no stack traces, detail only in server logs; failures closed, not open.
- **Ask the user first** before adding or changing an auth flow, storing a new kind of sensitive data, adding an external integration or upload handler, changing CORS or rate limits, or granting elevated roles.

Condensed from agent-skills references/security-checklist.md and security-and-hardening (MIT, see NOTICE.md).
