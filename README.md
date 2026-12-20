# ai4-resolver

The human remembers the name. Software resolves the agent.

```text
architect.ai4
  → Unstoppable resolution
  → minimal ERC-8004 identity pointer
  → ERC-8004 registration file
  → MCP / A2A / web services
  → normalized AI⁴ AgentProfile
```

The official read-only resolver for .ai4 agent identities. It builds on top of Unstoppable without replacing it. `.ai4` ownership is not trust. ERC-8004 is still a Draft and can change. Singulant Proof and AI⁴ Authority are optional and are not identity. No token is required to resolve a name.

Identity is not trust. Unstoppable names the agent. ERC-8004 is the machine identity. MCP and A2A are service discovery. Proof is evidence. Authority is declared policy. A wallet signs or receives; it is not authorization to spend.

## Quick start

```bash
git clone https://github.com/TheSingulant/ai4-resolver
cd ai4-resolver
npm install
npm test
npx ai4-resolve architect.ai4
npx ai4-resolve architect.ai4 --json
```

`npm install` compiles the CLI. `npm test` is offline. The last command reads Polygon.

Offline full parse, explicitly not on-chain:

```bash
npx ai4-resolve architect.ai4 --fixture examples/architect.ai4.simulated-linked.json
```

Live network test, skipped unless you opt in:

```bash
AI4_LIVE=1 npm test
```

Optional environment:

| Variable | Effect |
| --- | --- |
| `POLYGON_RPC_URL` | Polygon RPC used for `.ai4`. Replaces the public list. The URL is not printed. |
| `UD_API_KEY` | If set, the Resolution HTTP API is a fallback after ProxyReader fails. Never commit a key. |
| `AI4_LIVE` | Set to `1` to run the live `architect.ai4` test. |

On 2026-09-28, `https://polygon-rpc.com` returned HTTP 401 (`API key disabled`). The default public list tries `https://polygon-bor-rpc.publicnode.com` first and keeps `polygon-rpc.com` as a fallback. `POLYGON_RPC_URL` overrides both.

## What a resolve does

1. Read the `.ai4` name on Polygon UNS (`eip155:137`) through ProxyReader `getData` (resolver, owner, and the probed records in one call). `getMany` is the values-only sibling on the same contract; the resolver uses `getData` because it also returns the owner.
2. If that RPC read fails and `UD_API_KEY` is set, try the Resolution HTTP API. Otherwise fall back to the public Profile API. Profile data can omit records the owner has not published. `cryptoVerifications` are ownership notes, not payment addresses.
3. Parse an ERC-8004 pointer if one is present. Do not invent one.
4. Read `ownerOf`, `tokenURI`, and `getAgentWallet` on the registry in the pointer. Fetch the registration file. Accept it only when `registrations[]` binds back to that registry and agent id.
5. Emit one AgentProfile. Missing data stays `unavailable` or `null`.

UNS contracts used for `.ai4`:

| Contract | Address |
| --- | --- |
| UNSRegistry | `0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f` |
| ProxyReader | `0x91EDd8708062bd4233f4Dd0FCE15A7cb4d500091` |

`getData` cannot list unknown keys. The probe set is in `src/uns.ts` (`PROBE_KEYS`). A key outside that set is still parsed when a fixture or the Resolution API returns it.

## Canonical identity key

Phase 2B write format, not written by this repo:

```text
agent.erc8004 = eip155:{chainId}/erc721:{identityRegistry}/{agentId}
```

Example shape: `eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7`

`agent.erc8004` is an **AI⁴ convention** wrapping ERC-8004 and CAIP-19. It is not an industry-standard Unstoppable record key. The standards underneath it are ERC-8004 (`agentRegistry`, `agentId`), CAIP-19, and CAIP-2 / CAIP-10.

Accepted read aliases, which must agree with the canonical value when both are present:

- `agent.erc8004.registry` + `agent.erc8004.id`, with the registry value in CAIP-10 form `{namespace}:{chainId}:{registry}`
- `agentRegistry` + `agentId` in that same CAIP-10 shape

A bare registry address is rejected. A malformed canonical value is not repaired from an alias. Contradictions are `conflict`.

## Binding rule

Rule id: `phase-2a-owner-checksum`.

1. No pointer: identity `unavailable`. Binding is not applicable.
2. Pointer present, but the registration cannot be fetched, is malformed, or `registrations[]` does not bind that registry and agent id: `conflict`. Services from the rejected file are not applied.
3. Pointer plus a valid `registrations[]` binding, but the `.ai4` UNS owner is not checksum-equal to Identity `ownerOf(agentId)`: `unverified`.
4. Pointer plus a valid `registrations[]` binding and checksum-equal owners: `verified` for this demo.
5. Domain verification via registration services or a signed attestation is not applied.

Both addresses are eip155 accounts, so they can be compared even when the Identity registry is not on Polygon. Checksum equality is necessary for `verified` and is not sufficient for trust. It only establishes a control binding for the demo. Both objects existing is not enough to mark `verified`.

`declared` is in the binding vocabulary for a pointer that has not been checked. This resolver always checks, so a finished profile uses `unavailable`, `conflict`, `unverified`, or `verified`.

## Services, wallets, proof

ERC-8004 `services[]` is the catalog when the registration is accepted. Optional Unstoppable mirrors are `agent.endpoint.mcp`, `agent.endpoint.a2a`, `agent.endpoint.web`, and the ENSIP-26 forms `agent-endpoint[mcp|a2a|web]`. If those mirrors disagree with the registration, the profile keeps the ERC-8004 endpoint and sets the service status to `conflict`.

A2A: an endpoint that already is `https://host/.well-known/agent-card.json` is recognized. A host root with no query or hash gets a display-only card URL. The stored endpoint is not rewritten. Legacy `/.well-known/agent.json` is recognized and not rewritten.

MCP: only an explicit endpoint is shown. No MCP well-known URI is invented.

`ipfs.html.value` / `dweb.ipfs.hash` are website hashes. They do not upgrade a name to a linked agent. `architect.ai4` today is `name_only` with that legacy hash and no payments.

`crypto.ETH.address`, `crypto.SOL.address`, `crypto.<TICKER>.version.<CHAIN>.address`, and `token.<FAMILY>[.<NETWORK>[.<TOKEN>]].address` become `wallets.payment`. `identity.agent_wallet` comes only from ERC-8004 `getAgentWallet`. Payment is not authority, and it is not the agent wallet.

`agent.endpoint.proof` and `agent.endpoint.authority` (and the bracket aliases, and registration services of those names) are optional. Proof is evidence. Authority is declared policy. `supportedTrust` is a declaration, not a safety verdict. None of these are wired to production authorization.

## AI⁴ proof manifest records

AI⁴ v0.1 adds a separate integrity-bound proof manifest convention:

```text
ai4.proof        = https://.../manifest.json
ai4.proof.sha256 = <64 lowercase hex characters>
```

Both records must be present together. The resolver probes both keys on Polygon. For live resolution it fetches the manifest, hashes the raw response bytes with SHA-256, validates the v1 manifest shape, and requires the manifest subject to bind back to the same `.ai4` name. Fixture mode never performs the network fetch; it reports a syntactically valid pair as `declared`.

This is deliberately separate from `agent.endpoint.proof`. The endpoint advertises a proof service. `ai4.proof` binds a name to one specific machine-readable proof manifest and its exact bytes.

A verified manifest means the manifest bytes match `ai4.proof.sha256`, the schema is supported and valid, `subject.name` matches the resolved `.ai4` name, `issuer.type` is `uns-name`, `issuer.name` matches the resolved `.ai4` name, `issuer.owner` is present, and `issuer.owner` matches the resolved UNS owner. Verified does not mean truth, trust, safety, authorization, or endorsement. See `docs/AI4_RECORD_SPEC_V0_1.md` and `schemas/ai4-proof-manifest-v1.schema.json`.

### How the proof stays domain-bound

The resolver does not treat an AI⁴ proof as generic metadata. It carries an explicit domain anchor:

```text
rule        ai4-proof-domain-v0.1
name        architect.ai4
namehash    <EIP-137 namehash>
owner       <resolved UNS owner>
record_keys ai4.proof + ai4.proof.sha256
```

The manifest must also declare the same `.ai4` subject name. A digest match without the subject-name match is a `conflict`, not a verified proof binding.

### Verification transport boundary

The verifier accepts only HTTPS manifest URLs, rejects userinfo, validates resolved addresses against private and special-use ranges, revalidates redirects, limits redirects, requires a JSON media type, and caps manifest responses at 256 KiB.

Each manifest request, including every redirect hop, resolves the hostname, keeps only addresses that pass that IP policy, and opens TLS to one validated address. The original hostname stays the TLS server name and the Host header. The connection does not perform a second DNS lookup. See `SECURITY.md` for the limits that remain.

The SHA-256 digest is computed over the bytes exposed to the verifier after normal HTTP content decoding. It is not a hash of TLS framing or compressed on-wire bytes.

The built-in server binds to `127.0.0.1` by default. Pinning the manifest connection to a validated address reduces DNS rebinding between the check and the socket. It does not eliminate SSRF, and it does not make a public endpoint trustworthy.

## Status words

`resolved`, `declared`, `verified`, `unverified`, `conflict`, `unavailable`, `unsupported`.

Overall:

| Overall | When |
| --- | --- |
| `name_only` | The name resolves, with no payment records, no ERC-8004 pointer, and no explicit `agent.endpoint.*` records. A legacy IPFS hash can still be present. |
| `partial` | Some agent data is present, or binding is `unverified` or `conflict`. |
| `complete` | Binding is `verified`, nothing is in `conflict`, and at least one ERC-8004 MCP, A2A, or web service was accepted. |

The human CLI prints NAME, IDENTITY, PAYMENT ADDRESSES, SERVICES, TRUST, AUTHORITY, BINDING STATUS, and STATUS. Owner addresses are abbreviated (`0xA3Ac…501D`). `--json` keeps the full checksummed address because the binding comparison needs it.

## Layout

```text
cli.ts                 ai4-resolve
src/resolve.ts         orchestration
src/uns.ts             ProxyReader / optional HTTP fallback
src/erc8004.ts         pointer, registration binding, registry reads
src/normalize.ts       AgentProfile
src/schema.json
src/types.ts
examples/architect.ai4.current.json
examples/architect.ai4.simulated-linked.json
tests/
PHASE2A.md
```

## Production verifier

The built-in server stays on `127.0.0.1` unless `HOST` is set. Health, readiness, concurrency, and the deployment examples are in `docs/PRODUCTION_VERIFIER.md`. That document does not deploy a host, write DNS, or change proof status rules.

## Not in this phase

No domain writes, no signed transactions, no ERC-8004 registration, no deployed registration files, no contact with Unstoppable, and no spend. Phase 2B record writes stay approval-gated. See `PHASE2A.md`.
