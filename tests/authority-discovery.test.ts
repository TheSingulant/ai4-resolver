import { describe, expect, it } from "vitest";
import { authorityDiscovery } from "../src/authority-discovery.js";
import type { AgentProfile } from "../src/types.js";

function profile(): AgentProfile {
  return {
    name: "alpha.ai4",
    simulation: null,
    resolution: { source: "proxy_reader", owner_status: "resolved" },
    binding: { status: "verified", owners_checksum_equal: true },
    identity: { caip19: "eip155:137/erc721:0x1111111111111111111111111111111111111111/1" },
    trust: { proof_manifest: { status: "verified", subject_name: "alpha.ai4" } },
    services: { mcp: { endpoint: "https://example.com/mcp", status: "resolved" } },
    authority: { policy: "https://example.com/authority", status: "declared" },
  } as AgentProfile;
}

describe("authority discovery projection", () => {
  it("keeps verified identity separate from principal, delegation and execution", () => {
    const v = authorityDiscovery(profile());
    expect(v.identity.owner_binding_verified).toBe(true);
    expect(v.proof.manifest_subject_matches_name).toBe(true);
    expect(v.capabilities.mcp.endpoint).toBe("https://example.com/mcp");
    expect(v.capabilities.authority.endpoint).toBe("https://example.com/authority");
    expect(v.trusted_principal).toBeNull();
    expect(v.delegated_permissions).toBeNull();
    expect(v.eligible_for_authority_evaluation).toBe(false);
    expect(v.execution_authorized).toBe(false);
  });
  it.each(["conflict", "unverified", "unavailable"] as const)(
    "suppresses endpoints on %s binding", status => {
      const p = profile(); p.binding.status = status;
      const v = authorityDiscovery(p);
      expect(v.capabilities.mcp.endpoint).toBeNull();
      expect(v.capabilities.authority.endpoint).toBeNull();
      expect(v.execution_authorized).toBe(false);
    },
  );
  it("does not promote a mismatched proof subject", () => {
    const p = profile(); p.trust.proof_manifest.subject_name = "other.ai4";
    expect(authorityDiscovery(p).proof.manifest_subject_matches_name).toBe(false);
  });
  it("never promotes simulated profiles", () => {
    const p = profile();
    p.simulation = { label: "SIMULATED / NOT ON-CHAIN" };
    const v = authorityDiscovery(p);
    expect(v.identity.owner_binding_verified).toBe(false);
    expect(v.capabilities.mcp.endpoint).toBeNull();
    expect(v.capabilities.authority.endpoint).toBeNull();
  });
  it("retains conflict status without returning a usable authority endpoint", () => {
    const p = profile(); p.authority.status = "conflict";
    const v = authorityDiscovery(p);
    expect(v.capabilities.authority.status).toBe("conflict");
    expect(v.capabilities.authority.endpoint).toBeNull();
  });
});
