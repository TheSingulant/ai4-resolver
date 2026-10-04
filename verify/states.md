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

## Final status

The live status card uses only these existing meanings:

| Status | Meaning on this surface |
| --- | --- |
| `verified` | A connected verifier returned JSON status `verified`. The local read-only lookup never emits this. |
| `declared` | `ai4.proof` and `ai4.proof.sha256` are both present and syntactically valid. Bytes were not fetched here. |
| `unavailable` | No proof declaration was read, the name is not registered, or transport failed. |
| `unsupported` | A connected verifier or a fixture reported an unsupported schema. |
| `conflict` | The proof records disagree, or a fixture or verifier reported a binding conflict. |

HTTP status is not the proof status. `200` can carry a non-verified JSON status. `422` can carry `declared`, `unavailable`, `unsupported`, or `conflict`. The page reads the JSON status.

## DOMAIN ACTIVATION PENDING

UI copy only. Not a protocol status.

Shown when a live read of `architect.ai4` succeeds and both `ai4.proof` and `ai4.proof.sha256` are absent. The final status stays `unavailable`. Missing proof is not verified. Identity fields still render when resolution succeeds.

Other names with no proof records stay `unavailable` without that phrase.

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

## Prepared manifest panel

Labeled `PREPARED MANIFEST` and `SIMULATED / NOT ON-CHAIN`.

The production manifest URL and measured SHA-256 appear only in this panel. The production URL was not in this repo. No frozen digest was stored here. The panel hash was measured read-only from the published bytes. It is not an on-chain `ai4.proof.sha256` record.

A `verified` proof status inside that panel does not change the live result.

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

`AI4_VERIFIER_URL` is optional. When it is unset, this server performs the read-only lookup and does not claim `verified`.

## Local server

`verify/server.ts` serves this directory on `127.0.0.1` and exposes `GET /api/verify/{name}`. Start it locally with `npx vite-node verify/serve.ts`. It is a local aid for chain reads. It is not a deployment.
