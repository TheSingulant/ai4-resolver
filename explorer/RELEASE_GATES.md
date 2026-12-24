# Names Explorer v0.1: integration and release gate

Status: review branch only. No public launch or chain writes authorized.

## Local architecture

- `explorer/index.html` + `explorer/explorer.js` are static browser assets. The resolver does **not** serve these assets. A future operator must host them separately.
- Browser makes same-origin `GET /profile/{name.ai4}`; the API route is added to the existing Node 22 verifier runtime.
- The Node process stays on loopback, behind an approved TLS reverse proxy. The example nginx config currently forwards `/verify/`, not necessarily `/profile/`. A separate explicit, reviewed production config change is mandatory.
- Browser never fetches registration/proof URLs itself. Backend uses existing pinned HTTPS and DNS policy. Browser never executes MCP/A2A endpoints.
- `/profile/` responses are uncached `AgentProfile` with `checked_at`. Source metadata and limited verification semantics are displayed. No local storage or third-party trackers.

## Functional validation

1. `npm ci && npm test && npm run build` on exact review head.
2. Ensure existing `/verify/` remains unchanged and `/profile/` has bounded time/concurrency and valid CORS headers.
3. Browser E2E on desktop and mobile with a production-like reverse proxy and stubbed resolver: found, not found, owner mismatch, proof conflict, rate limit, timeout and malicious strings.
4. Test plain HTML DOM text treatment and CSP. UI uses `textContent`, not `innerHTML`.
5. Verify fixture data rejected from live API, explicit read timestamps, and no fabricated trust or permission status.

## Production hold points

- Threat-model independent review and approved reverse-proxy topology per issue #9.
- Explicit routing/CSP/security-headers review. Current `explorer/index.html` uses an inline CSS block and external module; its eventual CSP must be explicitly decided.
- No production UI can use the same-origin endpoint until the proxy routes it. No fallback to cross-origin or public direct-node ports.
- Request limits and logging verification, availability monitoring, rollback capture and external smoke tests.
- Separate Principal approval for release. This branch and PR do not authorize merging, WordPress changes, DNS, UNS/ERC-8004 writes, registration, wallet signing, or spending.

## Product constraints

This is single-name lookup, not an enumeration of all reported 974 registrations. `name_only` is valid; binding `verified` means only owner-matched ERC-8004 binding under the resolver rule. A proof-manifest `verified` result does not establish trust, truth, safety or authorization. The Profile API can omit records, and even ProxyReader probes only known keys.
