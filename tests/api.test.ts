import { describe, expect, it } from "vitest";
import { verificationView } from "../src/api.js";
import type { AgentProfile } from "../src/types.js";

function profile(): AgentProfile {
  return {
    schema_version: "ai4.agent-profile.v0",
    name: "architect.ai4",
    simulation: null,
    resolution: {
      provider: "unstoppable",
      naming_service: "UNS",
      chain: "eip155:137",
      chain_name: "Polygon",
      registry: "0x0000000000000000000000000000000000000001",
      proxy_reader: "0x0000000000000000000000000000000000000002",
      token_id: "1",
      namehash: "0xabc",
      owner: "0x0000000000000000000000000000000000000003",
      resolver: null,
      owner_status: "resolved",
      records: {},
      source: "fixture",
      rpc_source: null,
      status: "resolved",
      notes: []
    },
    identity: {
      standard: "none",
      caip19: null,
      agent_registry: null,
      agent_id: null,
      agent_uri: null,
      registry_address: null,
      chain: null,
      nft_owner: null,
      pointer_keys: [],
      agent_wallet: { address: null, source: "none", status: "unavailable", notes: [] },
      registration_name: null,
      status: "unavailable",
      notes: []
    },
    binding: { status: "unavailable", rule: "phase-2a-owner-checksum", owners_checksum_equal: null, notes: [] },
    wallets: { payment: [], status: "unavailable", notes: [] },
    services: {
      catalog_authority: "none",
      mcp: { endpoint: null, version: null, source: "none", status: "unavailable", record_keys: [], a2a_agent_card_url: null, a2a_agent_card_derived: false, drift: null, notes: [] },
      a2a: { endpoint: null, version: null, source: "none", status: "unavailable", record_keys: [], a2a_agent_card_url: null, a2a_agent_card_derived: false, drift: null, notes: [] },
      web: { endpoint: null, version: null, source: "none", status: "unavailable", record_keys: [], a2a_agent_card_url: null, a2a_agent_card_derived: false, drift: null, notes: [] },
      other: [],
      notes: []
    },
    trust: {
      proof: { endpoint: null, version: null, source: "none", status: "unavailable", record_keys: [], a2a_agent_card_url: null, a2a_agent_card_derived: false, drift: null, notes: [] },
      proof_manifest: {
        status: "verified",
        uri: "https://example.com/manifest.json",
        final_url: "https://example.com/manifest.json",
        declared_sha256: "a".repeat(64),
        computed_sha256: "a".repeat(64),
        schema_version: "ai4.proof-manifest.v1",
        subject_name: "architect.ai4",
        domain_binding: {
          rule: "ai4-proof-domain-v0.1",
          name: "architect.ai4",
          namehash: "0xabc",
          owner: "0x0000000000000000000000000000000000000003",
          record_keys: ["ai4.proof", "ai4.proof.sha256"]
        },
        notes: []
      },
      supported_trust: { values: [], status: "unavailable", notes: [] },
      notes: []
    },
    authority: { policy: null, source: "none", status: "unavailable", record_keys: [], drift: null, notes: [] },
    status: { overall: "partial", notes: [] }
  };
}

describe("verificationView", () => {
  it("exposes an explicit domain-oriented verification summary", () => {
    const out = verificationView(profile());
    expect(out.ok).toBe(true);
    expect(out.name).toBe("architect.ai4");
    expect(out.domain_binding).toMatchObject({
      status: "verified",
      rule: "ai4-proof-domain-v0.1",
      namehash: "0xabc"
    });
    expect(out.proof_manifest.status).toBe("verified");
    expect(out.identity_binding).toBe("unavailable");
  });
});
