# AI⁴ Verify states

Public read-only surface for one `.ai4` name. This page is not a deployment and it is not a second proof verifier. It does not write UNS records, connect a wallet, request a signature, or sign in.

Eventual public path: `https://www.thesingulant.ai/verify/`

## Page order

1. Status card
2. Identity
3. Proof Records
4. Manifest
5. Binding
6. Identity Binding
7. Verification Boundary

The prepared manifest sits in a separate panel. It is not part of the live result.

## Headlines

The page reads `proof_manifest.status` from JSON. It does not treat HTTP 200 as verified and it does not treat HTTP 422 as failure by itself.

| Protocol status | Primary headline | Secondary line |
| --- | --- | --- |
| `verified` | VERIFIED | Protocol status: verified |
| `declared` | DECLARED | Protocol status: declared |
| `conflict` | CONFLICT | Protocol status: conflict |
| `unsupported` | UNSUPPORTED | Protocol status: unsupported |
| `unavailable` on an ordinary name | UNAVAILABLE | Protocol status: unavailable |
| `unavailable` for live `architect.ai4` with both proof records absent | DOMAIN ACTIVATION PENDING | Protocol status: unavailable |

The secondary line stays smaller than the headline.

| Status | Meaning on this surface |
| --- | --- |
| `verified` | A connected verifier returned JSON status `verified`. The local read-only lookup never emits this. |
| `declared` | `ai4.proof` and `ai4.proof.sha256` are both present and syntactically valid. Bytes were not fetched here. |
| `unavailable` | No proof declaration was read, the name is not registered, or transport failed. |
| `unsupported` | A connected verifier or a fixture reported an unsupported schema. |
| `conflict` | The proof records disagree, or a fixture or verifier reported a binding conflict. |

## DOMAIN ACTIVATION PENDING

UI copy only. Not a protocol status.

Shown when a live read of `architect.ai4` succeeds and both `ai4.proof` and `ai4.proof.sha256` are absent. The protocol status stays `unavailable`. Missing proof is not a verification. Owner and namehash still render when the verifier returns them.

Other names with no proof records use the headline UNAVAILABLE.

## Identity

Shown when resolution succeeds:

- normalized name
- chain
- registry
- token ID
- namehash
- current owner
- resolver

## Proof records

`ai4.proof` and `ai4.proof.sha256`. Empty values render as `unavailable`.

## Manifest

Fetch status, declared SHA-256, computed SHA-256, schema version, subject name, and final URL.

On the local lookup path the manifest is not fetched. Fetch status is `not fetched` or `transport failed`. Declared SHA-256 is the on-chain record when one exists. Computed SHA-256 stays `unavailable` until a verifier supplies it.

## Binding

Subject match, issuer name match, issuer owner match, and domain binding status.

The local lookup does not check manifest bindings. Those three match fields stay `not checked`. Domain binding status follows the final status (`unavailable`, `declared`, or `conflict`).

## Identity binding

ERC-8004 binding status from the existing resolver: `declared`, `verified`, `unverified`, `conflict`, or `unavailable`.

This section is visually and semantically separate from proof binding. An ERC-8004 `verified` binding does not set the proof final status to `verified`. For live `architect.ai4` today, ERC-8004 binding is `unavailable` because no pointer is present.

## Verification boundary

Verification confirms record declaration, manifest byte integrity, schema, subject binding, issuer-name binding, and owner binding. It does not establish truth, reputation, authorization, safety, endorsement, or endpoint quality.

That sentence is the prominent boundary on the page. A collapsed How it fits control near the footer names Proof, Proof Binding, Verify, and Resolver.

When a verifier is connected, chain, registry, token ID, and resolver come from the read-only identity lookup. Owner and namehash are shown when that lookup agrees with the verifier. A disagreement is a display warning. It does not change the proof status.

## Simulation panel

Labeled `SIMULATED / NOT ON-CHAIN`. It is not the live result.

`FIXTURE VERIFICATION` runs an injected fixture through the real verifier. `PREPARED MANIFEST` asks that same verifier to fetch the published manifest. Neither one is a live UNS proof record. A verified status inside this panel does not verify the live name.

The production manifest URL appears only in the prepared block. It is not an on-chain `ai4.proof.sha256` record.

## Fixture statuses used by tests

| Fixture | Final status |
| --- | --- |
| Prepared `architect.ai4` manifest | `verified` inside the simulated panel only |
| Subject mismatch | `conflict` |
| Owner mismatch | `conflict` |
| Unsupported schema | `unsupported` |
| Unavailable transport | `unavailable` |

## HTTP when a verifier is connected

| HTTP | When |
| --- | --- |
| 200 | JSON status is `verified` |
| 422 | JSON status is a non-verified proof result |
| 400 | Invalid input |
| 404 | Unknown route |

The connected verifier returns 200 only when `proof_manifest.status` is `verified`, 422 for `declared`, `unavailable`, `unsupported`, or `conflict`, 400 for invalid input, and 404 for an unknown route. The page still follows the JSON status when the HTTP code and the JSON status disagree.

`AI4_VERIFIER_URL` is optional. When it is unset, this server performs the read-only lookup and does not claim `verified`. When it is set, the browser stays on this origin and this server calls `GET /verify/{name.ai4}` on the verifier.

Local simulation routes under `/api/sim/` run fixed injected cases through the verifier. They do not accept a caller-supplied URL.

## Local server

`verify/server.ts` serves this directory on `127.0.0.1` and exposes `GET /api/verify/{name}`. Start the verifier on `127.0.0.1:8787` and this page on `127.0.0.1:8790`. It is a local aid. It is not a deployment.
