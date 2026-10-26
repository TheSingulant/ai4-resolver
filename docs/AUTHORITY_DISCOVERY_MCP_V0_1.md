# AI4 .ai4 -> MCP authority discovery v0.1 — review proposal

**Status:** review-only. This proposal adds no public endpoints, registry records, production authorizations, MCP host configuration, or chain writes.

## Existing interfaces examined

- Resolver `AgentProfile` v0 includes Polygon UNS owner/namehash, ERC-8004 CAIP-19 pointer, an owner-match binding, separate MCP discovery slot, verified proof manifest, supported-trust declarations and declared authority policy endpoint.
- `src/uns.ts` already probes `agent.endpoint.mcp` and `agent.endpoint.authority` and legacy mirror keys. No new UNS keys are needed.
- `src/normalize.ts` uses the accepted ERC-8004 registration services as authoritative when available and preserves conflict status for mismatched mirror values. Endpoint liveness is not checked.
- Authority API pilot `ai4-gate-demo` PR #2 is local, authenticated, signed and metered but **always non-executing**.
- MCP PR #4 provides local stdio `evaluate_action`, `get_decision`, `verify_decision`. It requires a separately pinned Ed25519 signer and API bearer credentials, and never authorizes execution.

## Smallest additive change

`src/authority-discovery.ts` provides a **pure projection** from the existing `AgentProfile`. It uses a new **view version** `ai4.authority-discovery.v0.1`; the underlying `ai4.agent-profile.v0` schema and `/profile/`, `/verify/` behavior remain unchanged.

The projection reports owner binding, proof subject binding and advertised MCP/authority services. It suppresses usable endpoint values when the identity binding is not verified or when the profile is simulated. A `declared` authority endpoint is not an authenticated principal. It intentionally outputs `trusted_principal=null`, `delegated_permissions=null`, `eligible_for_authority_evaluation=false` and `execution_authorized=false` in **every** case.

This is **not** a signed capability descriptor. It must not be used for automatic MCP installation or URL fetching, and does not assert the endpoint's operator is the holder or delegate of the domain.

## Proposed trust flow (future, not yet implemented)

1. Resolve a name and preserve Polygon UNS ownership and provenance.
2. Verify any accepted ERC-8004 registration and its existing owner-match rule.
3. Inspect proof manifest bytes, digest and exact subject name separately.
4. Display any advertised MCP/authority endpoint as non-executable discovery metadata. Never auto-connect.
5. Obtain **trusted principal, delegation policy, API credential and signer** through an independently configured operator trust anchor, not solely the domain's own records.
6. Let a trusted local MCP host ask the existing Authority API pilot for a narrowly scoped assessment; independently check signature, expiry, subject, request ID and exact tool arguments.
7. Even a signed `ALLOW` remains assessment evidence (`execution_authorized=false`) until a separately reviewed enforcement system is built.

## Offline resolver-to-discovery acceptance test

`tests/authority-discovery-integration.test.ts` runs `resolveAgent` with explicit simulated UNS fixtures, then passes the resulting `AgentProfile` to the new discovery projection. The test confirms that published MCP/authority URLs remain visible as *declarations* in the resolver profile but are not promoted to trusted usable endpoints in the discovery view. A name-only fixture must also remain without endpoints or authority. This test makes no external requests and does not require credentials.

Run locally with `npm ci && npm test && npm run build`. These commands are an operator instruction, not a claim that CI or tests have passed. The current branch has not yet completed an observed test run.

## Local test plan

- Typecheck, unit tests and build the resolver branch; run `tests/authority-discovery.test.ts`.
- Verify verified owner match with declared services produces metadata but no principal/delegation/execution authority.
- Verify unverified, unavailable and conflicting bindings suppress usable endpoints.
- Verify mismatched proof manifest subjects never count as exact-subject evidence.
- Verify fixtures cannot create a verified live discovery result.
- Verify no network access, signatures, service execution, new HTTP routes or registry writes occur in this module.
- Separately test the MCP PR #4 stdio protocol with an in-memory mocked Authority API; assert `ALLOW` and `REQUIRE_APPROVAL` remain non-executable.
- Before any external Unstoppable AI compatibility test: confirm workspace supports spawning stdio and securing credentials; perform independent sandbox/security review and obtain principal approval. No plugin installation or Unstoppable access is claimed here.
- Before any production action: same-run real private Constrain+Proof dependency test, independently pinned signing keys, operator trust anchor, delegation validation, and security signoff.

## Caveats

The current resolver's verified binding is a checksum-equal owner rule, not general principal authentication. The proof verifier checks declared integrity and subject binding, not content truth or authorization. The signed Authority API assessment and metering receipt use separate trust/signing boundaries; the MCP draft currently does not independently verify the full metering receipt. No partnership or native integration is established.

**No new on-chain schema or public deployment is recommended.**
