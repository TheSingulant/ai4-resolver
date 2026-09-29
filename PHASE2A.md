# AI⁴ Resolver Phase 2A

**AI4_RESOLVER_PHASE2A=PASS**

Date: 2026-09-28  
Mode: read-only adapter. No Unstoppable writes, no signed Polygon transactions, no ERC-8004 registration, no registration-file deploy, no contact with Unstoppable, no spend.

## Repository

| Item | Value |
| --- | --- |
| Repo | https://github.com/TheSingulant/ai4-resolver |
| Branch | `cursor/phase-2a-adapter-5deb` |
| PR | https://github.com/TheSingulant/ai4-resolver/pull/1 |
| Resolver commit | `f5a91b2ea963a37a635e1d3094b21df25d0cd197` |
| PR-open commit | `b9c2efcd3c55d882bf24a41825b468d38b05f914` |
| Head SHA | Branch head of `cursor/phase-2a-adapter-5deb`. The pull request body records it after this PR-link update. |

## Files

- `README.md`
- `PHASE2A.md`
- `package.json`, `package-lock.json`
- `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`
- `cli.ts` (bin `ai4-resolve`)
- `src/resolve.ts`, `src/uns.ts`, `src/erc8004.ts`, `src/normalize.ts`, `src/schema.json`, `src/types.ts`
- `examples/architect.ai4.current.json`
- `examples/architect.ai4.simulated-linked.json`
- `tests/pointer.test.ts`, `tests/profile.test.ts`, `tests/cli.test.ts`, `tests/current-example.test.ts`, `tests/live.test.ts`, `tests/helpers.ts`
- `tests/fixtures/architect.profile.json`

## Tests

`npm test` (offline): **29 passed, 1 skipped**. The skipped test is the live network test.

`AI4_LIVE=1 npx vitest run tests/live.test.ts`: **passed**. It resolved `architect.ai4` through ProxyReader and required `overall=name_only`, identity `unavailable`, payments `unavailable`, and no `agent.erc8004` record.

Covered offline: recorded `.ai4` profile parse, namehash vector, missing pointer, malformed pointer, alias agreement and contradiction, valid ERC-8004 binding, mismatched `registrations[]`, registration fetch failure, endpoint parsing, conflicting mirrors, A2A card URL recognition and host-root derivation, no invented MCP well-known URI, payment vs `agent_wallet` separation, owner match `verified`, owner mismatch `unverified`, unavailable fields, no fabricated defaults, deterministic output for a fixed fixture, and the committed live snapshot.

## Live `architect.ai4` profile

Read on 2026-09-28 via ProxyReader `getData`. RPC that succeeded: `https://polygon-bor-rpc.publicnode.com`. `https://polygon-rpc.com` returned HTTP 401 (`API key disabled`) and was not used.

Human owner abbreviation: `0xA3Ac…501D` (EIP-55 form of the address previously abbreviated `0xa3ac…501d`).

Observed facts, not inferred:

- Name resolves on UNS, Polygon `eip155:137`.
- Owner and resolver are set. Resolver equals the UNS registry.
- The only probed record present is `ipfs.html.value` = `QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S`.
- No `crypto.*`, `token.*`, or `agent.*` records in the probe set.
- Identity `unavailable`. Binding not applicable. Payments `unavailable`. Overall `name_only`.
- The IPFS hash is shown as a legacy website record. It does not make the name a linked agent.

Full profile: `examples/architect.ai4.current.json` (also copied below).

## Simulated linked profile

`examples/architect.ai4.simulated-linked.json` is labeled **SIMULATED / NOT ON-CHAIN**. The CLI was run with `--fixture` and did not call Polygon or an Identity registry.

The fixture uses placeholder addresses (`0x1111…1111` as both UNS owner and NFT owner, a different `0x3333…3333` agent wallet, and `0x2222…2222` as the ETH payment record). Agent id `7` and the `.example` endpoints are not a live registration.

Result: binding `verified` under the Phase 2A checksum rule, catalog from ERC-8004, MCP / A2A / web resolved, proof and authority declared as such, `supportedTrust: ["reputation"]` kept as a declaration, payment records separated from `agent_wallet`, overall `complete`, `simulation.label` = `SIMULATED / NOT ON-CHAIN`.

## Canonical proposed UD identity key

```text
agent.erc8004 = eip155:{chainId}/erc721:{identityRegistry}/{agentId}
```

For a Polygon Identity registration the chain id is `137` and the registry is the address verified below. The value is one CAIP-19 string.

This key is an **AI⁴ convention** wrapping ERC-8004 and CAIP-19. It is **not** an industry-standard Unstoppable record key. Existing standards used, unchanged: ERC-8004 (`agentRegistry`, `agentId`), CAIP-19, CAIP-2 / CAIP-10.

Read aliases (not the write format): `agent.erc8004.registry` + `agent.erc8004.id`, and CAIP-10 `agentRegistry` + `agentId`. They must agree with `agent.erc8004` when more than one form is present.

## Binding verification rule

Rule id: `phase-2a-owner-checksum`.

1. If no pointer: identity `unavailable`; binding is not applicable.
2. If a pointer is present but registration fetch fails, the file is malformed, or `registrations[]` does not bind that registry and agent id: `conflict`. Fail closed. Do not apply services from the rejected file.
3. If the pointer and `registrations[]` bind, but the `.ai4` UNS owner is not checksum-equal to ERC-8004 `ownerOf(agentId)`: `unverified`. The pointer is declared. Ownership is not matched.
4. If the pointer and `registrations[]` bind, and the UNS name owner is checksum-equal to the Identity NFT owner: `verified` for the Phase 2A demo.
5. Not required now: domain verification via registration services or a signed attestation.

EVM addresses are compared by EIP-55 checksum. The Identity chain does not have to be Polygon; both values are eip155 accounts. Same-address match is necessary for `verified` and is not sufficient for trust. It only establishes control binding for the demo. Both objects existing is not enough.

## ERC-8004 candidates for Phase 2B

Source list: `erc-8004-contracts` README (Identity mainnet CREATE2 `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, testnet family `0x8004A818BFB912233c491871b3d84c89A494BD9e`). Liveness below was checked on 2026-09-28 with `eth_getCode` plus `name()` / `symbol()`. Code size was 130 bytes in every success, which is proxy-sized. `name()` returned `AgentIdentity` and `symbol()` returned `AGENT` through that proxy. The implementation address behind the proxy was not read.

| Chain | CAIP-2 | Address checked | Result |
| --- | --- | --- | --- |
| Polygon | `eip155:137` | mainnet CREATE2 | Code present. `AgentIdentity` / `AGENT`. |
| Base | `eip155:8453` | mainnet CREATE2 | Code present. `AgentIdentity` / `AGENT`. |
| Optimism | `eip155:10` | mainnet CREATE2 | Code present. `AgentIdentity` / `AGENT`. |
| Ethereum | `eip155:1` | mainnet CREATE2 | Code present. `AgentIdentity` / `AGENT`. |
| Sepolia | `eip155:11155111` | testnet family | Code present. `AgentIdentity` / `AGENT`. |
| Base Sepolia | `eip155:84532` | testnet family | Code present. `AgentIdentity` / `AGENT`. |
| OP Sepolia | `eip155:11155420` | testnet family | Code present. `AgentIdentity` / `AGENT`. |
| Polygon Amoy | `eip155:80002` | testnet family | Code present via `https://polygon-amoy-bor-rpc.publicnode.com`. `https://rpc-amoy.polygon.technology` did not resolve (DNS). |

**Phase 2B recommendation:** Polygon `eip155:137`, Identity `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`. `.ai4` already lives on Polygon UNS, and Identity is deployed there. Base and Optimism are verified alternates at the same CREATE2 address if a later decision prefers those L2s. Ethereum mainnet is verified and is not the low-cost preference. This pass did not call every chain listed in the contracts repo.

ERC-8004 remains Draft. The contracts README still warns that the Validation registry is under active update. Validation was not read and is not part of this adapter.

## Unknowns

- `architect.ai4` still has no payment records and no `agent.erc8004` pointer. That is a later, approval-gated write.
- `polygon-rpc.com` is not a working public endpoint right now (HTTP 401).
- On-chain reads are a fixed probe list, not a full key enumeration.
- The public Profile API can omit records. It is only a fallback.
- MCP well-known discovery is not settled. This resolver does not guess one.
- Phase 2A does not do ENSIP-25 / domain-control verification.
- Gas for a future `register` and for the UNS record update was not measured (see below).
- USD price of POL was not queried.
- Chains in `erc-8004-contracts` other than the table above were not checked.
- Amoy's documented RPC hostname failed DNS; a different public RPC worked.
- Wallet UIs may prefer a specific SOL record key. `crypto.SOL.address` is parsed when present; no wallet matrix was run.
- ERC-8004 Validation mainnet status was not re-checked.

## Security review

- The package has no write path: no `eth_sendTransaction`, no UNS `set` / `setMany`, no `register`, no `setAgentURI`, no `setAgentWallet`.
- No API key, seed, or private key is in the repo. `UD_API_KEY` is read from the environment at process start and is not copied into the profile. A custom `POLYGON_RPC_URL` is labeled `env:POLYGON_RPC_URL` and stripped from RPC error text.
- Human output abbreviates owner addresses. `--json` includes the full checksummed owner because it is public chain state and the binding rule compares it. Do not treat that JSON as an authorization token.
- Registration fetch allows `https`, `ipfs` (via `https://ipfs.io`), and `data:application/json` only. HTTP URLs are rejected. Redirects must stay on `https`. Bodies over 512 KB are rejected. Non-JSON is `conflict`.
- Malformed pointers and contradictory bindings fail closed. There is no silent coercion of chain ids, token ids, or service URLs (comparison is exact, including trailing slashes).
- `supportedTrust`, proof, and authority are labeled as declarations. They are not safety and they are not production authorization.
- Checksum-equal owners are a demo control binding, not trust and not spend permission.
- A resolved name is not permission to move funds or call a privileged tool.
- The simulated fixture is labeled and cannot be confused with a Polygon read (`simulation.label`, `source: fixture`).

## Phase 2B transactions and cost

Not performed. No `eth_estimateGas`, no signed transaction, no record write.

If an owner later approves a demo, the writes are:

1. Publish the registration JSON at HTTPS or IPFS. That is off-chain if the host already exists.
2. One transaction on the chosen chain: Identity `register(agentURI)` at the verified registry, from the key that should own the NFT. For the recommended chain that is Polygon `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`. The UNS owner must be that same address for Phase 2A `verified` to succeed after the write.
3. Optional second transaction: `setAgentWallet` if the agent wallet should differ from the NFT owner. The contract requires an EIP-712 or ERC-1271 proof. Skipped when the default wallet is acceptable.
4. One Polygon transaction by the `architect.ai4` owner updating UNS records: canonical `agent.erc8004` CAIP-19, any desired `crypto.*` / `token.*` payment records, and optional thin `agent.endpoint.*` mirrors. The full registration file must not be copied into UNS.

Gas and POL cost are **not determinable** from this pass. A spot `eth_gasPrice` on Polygon at block 94622989 was `311985534559` wei (about 312 gwei) via `polygon-bor-rpc.publicnode.com`. That is a fee reading, not a gas-limit measurement.

A `Registered` log in a nearby 8,000-block window was inside a Gnosis Safe `execTransaction` (`to` was not the Identity registry; selector `0x6a761202`; 13 logs; `gasUsed` 770967). That number is the outer transaction and is **not** a quote for `register(string)`. It is not used as a cost.

## Profiles

The JSON blocks below are the CLI output from this pass.

### `examples/architect.ai4.current.json`

```json
{
  "schema_version": "ai4.agent-profile.v0",
  "name": "architect.ai4",
  "simulation": null,
  "resolution": {
    "provider": "unstoppable",
    "naming_service": "UNS",
    "chain": "eip155:137",
    "chain_name": "Polygon",
    "registry": "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    "proxy_reader": "0x91EDd8708062bd4233f4Dd0FCE15A7cb4d500091",
    "token_id": "46427832994181145972974667562215467394271885446632259415522390644153315304605",
    "namehash": "0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d",
    "owner": "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D",
    "resolver": "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    "owner_status": "resolved",
    "records": {
      "ipfs.html.value": "QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S"
    },
    "source": "proxy_reader",
    "rpc_source": "public:https://polygon-bor-rpc.publicnode.com",
    "status": "resolved",
    "notes": [
      "Records are the probed key set returned by ProxyReader getData. Unset keys are omitted. This is not a full on-chain key enumeration."
    ]
  },
  "identity": {
    "standard": "none",
    "caip19": null,
    "agent_registry": null,
    "agent_id": null,
    "agent_uri": null,
    "registry_address": null,
    "chain": null,
    "nft_owner": null,
    "pointer_keys": [],
    "agent_wallet": {
      "address": null,
      "source": "none",
      "status": "unavailable",
      "notes": [
        "No agent wallet was read. Payment records were not copied here."
      ]
    },
    "registration_name": null,
    "status": "unavailable",
    "notes": [
      "No agent.erc8004 pointer on this name. Binding is not applicable."
    ]
  },
  "binding": {
    "status": "unavailable",
    "rule": "phase-2a-owner-checksum",
    "owners_checksum_equal": null,
    "notes": [
      "Binding is not applicable without an ERC-8004 pointer.",
      "Phase 2A binding rule (phase-2a-owner-checksum): 1. No pointer → identity unavailable; binding unavailable (not applicable). 2. Pointer present but the registration cannot be fetched, is malformed, or registrations[] does not bind that registry and agentId → conflict. 3. Pointer plus a valid registrations[] binding, but the .ai4 UNS owner is not checksum-equal to Identity ownerOf(agentId) → unverified. 4. Pointer plus a valid registrations[] binding and checksum-equal owners → verified. 5. Domain verification via registration services or a signed attestation is not applied. Checksum-equal owners are necessary for verified and are not sufficient for trust. Both objects existing is not enough."
    ]
  },
  "wallets": {
    "payment": [],
    "status": "unavailable",
    "notes": [
      "Payment addresses come from Unstoppable crypto.* and token.* records. They are not identity.agent_wallet and they are not spending authority.",
      "No crypto.* or token.* payment records in the resolved record map."
    ]
  },
  "services": {
    "catalog_authority": "none",
    "mcp": {
      "endpoint": null,
      "version": null,
      "source": "none",
      "status": "unavailable",
      "record_keys": [],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "No endpoint in the ERC-8004 catalog or on the name."
      ]
    },
    "a2a": {
      "endpoint": null,
      "version": null,
      "source": "none",
      "status": "unavailable",
      "record_keys": [],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "No endpoint in the ERC-8004 catalog or on the name."
      ]
    },
    "web": {
      "endpoint": "ipfs://QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S",
      "version": null,
      "source": "unstoppable.record",
      "status": "resolved",
      "record_keys": [
        "ipfs.html.value"
      ],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "Legacy or DWeb website hash from Unstoppable. This is not an ERC-8004 web service and not an https agent endpoint."
      ]
    },
    "other": [],
    "notes": [
      "MCP endpoints are only those explicitly published. No /.well-known MCP URI is invented.",
      "When an ERC-8004 registration is accepted, its services[] catalog is authoritative over Unstoppable mirrors."
    ]
  },
  "trust": {
    "proof": {
      "endpoint": null,
      "version": null,
      "source": "none",
      "status": "unavailable",
      "record_keys": [],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "No endpoint in the ERC-8004 catalog or on the name."
      ]
    },
    "supported_trust": {
      "values": [],
      "status": "unavailable",
      "notes": [
        "No supportedTrust array in an accepted registration file."
      ]
    },
    "notes": [
      "Proof is an evidence service. It is not identity and it is not a safety verdict.",
      "supportedTrust values are declarations only. They are not verified."
    ]
  },
  "authority": {
    "policy": null,
    "source": "none",
    "status": "unavailable",
    "record_keys": [],
    "drift": null,
    "notes": [
      "Authority is a declared policy endpoint. It is not identity, not safety, and not production authorization.",
      "No endpoint in the ERC-8004 catalog or on the name."
    ]
  },
  "status": {
    "overall": "name_only",
    "notes": [
      "Identity is not trust. Unstoppable names the agent. ERC-8004 identifies the NFT. MCP and A2A are service discovery. Proof is evidence. Authority is declared policy. A wallet is not authorization to spend.",
      "The name resolves. No payment records and no ERC-8004 pointer were present. A legacy website hash, if any, does not upgrade this to a linked agent."
    ]
  }
}
```

### Simulated profile (`--fixture examples/architect.ai4.simulated-linked.json --json`)

```json
{
  "schema_version": "ai4.agent-profile.v0",
  "name": "architect.ai4",
  "simulation": {
    "label": "SIMULATED / NOT ON-CHAIN"
  },
  "resolution": {
    "provider": "unstoppable",
    "naming_service": "UNS",
    "chain": "eip155:137",
    "chain_name": "Polygon",
    "registry": "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    "proxy_reader": "0x91EDd8708062bd4233f4Dd0FCE15A7cb4d500091",
    "token_id": "46427832994181145972974667562215467394271885446632259415522390644153315304605",
    "namehash": "0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d",
    "owner": "0x1111111111111111111111111111111111111111",
    "resolver": "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    "owner_status": "resolved",
    "records": {
      "agent.endpoint.a2a": "https://agent.architect.ai4.example/.well-known/agent-card.json",
      "agent.endpoint.authority": "https://authority.architect.ai4.example/policy",
      "agent.endpoint.mcp": "https://mcp.architect.ai4.example/mcp",
      "agent.endpoint.proof": "https://proof.architect.ai4.example/status",
      "agent.endpoint.web": "https://architect.ai4.example/",
      "agent.erc8004": "eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7",
      "crypto.ETH.address": "0x2222222222222222222222222222222222222222",
      "crypto.SOL.address": "SimulatedSolanaAddress111111111111111111111",
      "crypto.USDC.version.ERC20.address": "0x5555555555555555555555555555555555555555",
      "ipfs.html.value": "QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S",
      "token.EVM.ETH.address": "0x2222222222222222222222222222222222222222"
    },
    "source": "fixture",
    "rpc_source": null,
    "status": "resolved",
    "notes": [
      "SIMULATED / NOT ON-CHAIN. These records were supplied by a fixture. No Polygon call was made."
    ]
  },
  "identity": {
    "standard": "ERC-8004",
    "caip19": "eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7",
    "agent_registry": "eip155:137:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    "agent_id": "7",
    "agent_uri": "https://architect.ai4.example/registration.json",
    "registry_address": "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    "chain": "eip155:137",
    "nft_owner": "0x1111111111111111111111111111111111111111",
    "pointer_keys": [
      "agent.erc8004"
    ],
    "agent_wallet": {
      "address": "0x3333333333333333333333333333333333333333",
      "source": "erc8004.getAgentWallet",
      "status": "resolved",
      "notes": [
        "On-chain getAgentWallet. Payment records stay on Unstoppable. This wallet is not spending authority."
      ]
    },
    "registration_name": "architect.ai4 simulated",
    "status": "verified",
    "notes": [
      "SIMULATED / NOT ON-CHAIN. Identity fields were supplied by the fixture. No registry call was made.",
      "UNS owner and Identity NFT owner are checksum-equal. Phase 2A demo binding verified.",
      "Same-address match establishes control binding for this demo only. It is not sufficient for trust."
    ]
  },
  "binding": {
    "status": "verified",
    "rule": "phase-2a-owner-checksum",
    "owners_checksum_equal": true,
    "notes": [
      "SIMULATED / NOT ON-CHAIN. Identity fields were supplied by the fixture. No registry call was made.",
      "UNS owner and Identity NFT owner are checksum-equal. Phase 2A demo binding verified.",
      "Same-address match establishes control binding for this demo only. It is not sufficient for trust.",
      "Phase 2A binding rule (phase-2a-owner-checksum): 1. No pointer → identity unavailable; binding unavailable (not applicable). 2. Pointer present but the registration cannot be fetched, is malformed, or registrations[] does not bind that registry and agentId → conflict. 3. Pointer plus a valid registrations[] binding, but the .ai4 UNS owner is not checksum-equal to Identity ownerOf(agentId) → unverified. 4. Pointer plus a valid registrations[] binding and checksum-equal owners → verified. 5. Domain verification via registration services or a signed attestation is not applied. Checksum-equal owners are necessary for verified and are not sufficient for trust. Both objects existing is not enough."
    ]
  },
  "wallets": {
    "payment": [
      {
        "record_key": "crypto.ETH.address",
        "address": "0x2222222222222222222222222222222222222222",
        "family": "crypto",
        "ticker": "ETH",
        "version": null,
        "network": null,
        "token": null,
        "source": "unstoppable",
        "status": "resolved",
        "notes": []
      },
      {
        "record_key": "crypto.SOL.address",
        "address": "SimulatedSolanaAddress111111111111111111111",
        "family": "crypto",
        "ticker": "SOL",
        "version": null,
        "network": null,
        "token": null,
        "source": "unstoppable",
        "status": "resolved",
        "notes": []
      },
      {
        "record_key": "crypto.USDC.version.ERC20.address",
        "address": "0x5555555555555555555555555555555555555555",
        "family": "crypto",
        "ticker": "USDC",
        "version": "ERC20",
        "network": null,
        "token": null,
        "source": "unstoppable",
        "status": "resolved",
        "notes": []
      },
      {
        "record_key": "token.EVM.ETH.address",
        "address": "0x2222222222222222222222222222222222222222",
        "family": "token",
        "ticker": null,
        "version": null,
        "network": "ETH",
        "token": null,
        "source": "unstoppable",
        "status": "resolved",
        "notes": []
      }
    ],
    "status": "resolved",
    "notes": [
      "Payment addresses come from Unstoppable crypto.* and token.* records. They are not identity.agent_wallet and they are not spending authority."
    ]
  },
  "services": {
    "catalog_authority": "erc8004",
    "mcp": {
      "endpoint": "https://mcp.architect.ai4.example/mcp",
      "version": "2025-06-18",
      "source": "both",
      "status": "resolved",
      "record_keys": [
        "agent.endpoint.mcp"
      ],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "ERC-8004 service and Unstoppable mirror match exactly."
      ]
    },
    "a2a": {
      "endpoint": "https://agent.architect.ai4.example/.well-known/agent-card.json",
      "version": "1.0.0",
      "source": "both",
      "status": "resolved",
      "record_keys": [
        "agent.endpoint.a2a"
      ],
      "a2a_agent_card_url": "https://agent.architect.ai4.example/.well-known/agent-card.json",
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "ERC-8004 service and Unstoppable mirror match exactly.",
        "A2A endpoint matches the /.well-known/agent-card.json convention."
      ]
    },
    "web": {
      "endpoint": "https://architect.ai4.example/",
      "version": "v1",
      "source": "both",
      "status": "resolved",
      "record_keys": [
        "agent.endpoint.web"
      ],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "ERC-8004 service and Unstoppable mirror match exactly.",
        "An IPFS website hash is also set on the name and was not substituted for this web endpoint."
      ]
    },
    "other": [
      {
        "name": "ENS",
        "endpoint": "architect.ai4",
        "version": null,
        "source": "erc8004.services",
        "status": "resolved",
        "notes": [
          "Advertised service kept as published. It is not a Phase 2A binding check and it was not fetched."
        ]
      }
    ],
    "notes": [
      "MCP endpoints are only those explicitly published. No /.well-known MCP URI is invented.",
      "When an ERC-8004 registration is accepted, its services[] catalog is authoritative over Unstoppable mirrors."
    ]
  },
  "trust": {
    "proof": {
      "endpoint": "https://proof.architect.ai4.example/status",
      "version": null,
      "source": "both",
      "status": "resolved",
      "record_keys": [
        "agent.endpoint.proof"
      ],
      "a2a_agent_card_url": null,
      "a2a_agent_card_derived": false,
      "drift": null,
      "notes": [
        "ERC-8004 service and Unstoppable mirror match exactly."
      ]
    },
    "supported_trust": {
      "values": [
        "reputation"
      ],
      "status": "declared",
      "notes": [
        "Declared by the registration file. Presence is not verification of any trust model."
      ]
    },
    "notes": [
      "Proof is an evidence service. It is not identity and it is not a safety verdict.",
      "supportedTrust values are declarations only. They are not verified."
    ]
  },
  "authority": {
    "policy": "https://authority.architect.ai4.example/policy",
    "source": "both",
    "status": "declared",
    "record_keys": [
      "agent.endpoint.authority"
    ],
    "drift": null,
    "notes": [
      "Authority is a declared policy endpoint. It is not identity, not safety, and not production authorization.",
      "ERC-8004 service and Unstoppable mirror match exactly."
    ]
  },
  "status": {
    "overall": "complete",
    "notes": [
      "SIMULATED / NOT ON-CHAIN. This profile was not read from Polygon or an Identity Registry.",
      "Identity is not trust. Unstoppable names the agent. ERC-8004 identifies the NFT. MCP and A2A are service discovery. Proof is evidence. Authority is declared policy. A wallet is not authorization to spend."
    ]
  }
}
```
