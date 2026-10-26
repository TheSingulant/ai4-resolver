/**
 * AI4 authority discovery v0.1: a pure projection of an existing AgentProfile.
 *
 * No new UNS keys, external calls, executable grants, or profile schema changes.
 * This describes discoverability, not principal authentication or authorization.
 */
import type { AgentProfile } from "./types.js";

export interface AuthorityDiscoveryV01 {
  schema_version: "ai4.authority-discovery.v0.1";
  name: string;
  identity: {
    binding_status: AgentProfile["binding"]["status"];
    erc8004_caip19: string | null;
    owner_binding_verified: boolean;
  };
  proof: {
    manifest_status: AgentProfile["trust"]["proof_manifest"]["status"];
    manifest_subject_matches_name: boolean;
  };
  capabilities: {
    mcp: { endpoint: string | null; status: AgentProfile["services"]["mcp"]["status"] };
    authority: { endpoint: string | null; status: AgentProfile["authority"]["status"] };
  };
  eligible_for_authority_evaluation: false;
  trusted_principal: null;
  delegated_permissions: null;
  execution_authorized: false;
  notes: string[];
}

export function authorityDiscovery(profile: AgentProfile): AuthorityDiscoveryV01 {
  const simulated = profile.simulation !== null || profile.resolution.source === "fixture";
  const ownerBindingVerified = !simulated &&
    profile.resolution.owner_status === "resolved" &&
    profile.binding.status === "verified" &&
    profile.binding.owners_checksum_equal === true;
  const proofStatus = profile.trust.proof_manifest.status;
  const subjectMatches = !simulated && proofStatus === "verified" &&
    profile.trust.proof_manifest.subject_name === profile.name;
  const mcp = profile.services.mcp;
  const authority = profile.authority;
  // An unverified/conflicted identity cannot be treated as a bound authority service.
  // Even a verified identity is only discovery evidence, not an authority grant.
  const authorityEndpoint = ownerBindingVerified && authority.status === "declared" ? authority.policy : null;
  const mcpEndpoint = ownerBindingVerified && mcp.status === "resolved" ? mcp.endpoint : null;
  return {
    schema_version: "ai4.authority-discovery.v0.1",
    name: profile.name,
    identity: {
      binding_status: profile.binding.status,
      erc8004_caip19: profile.identity.caip19,
      owner_binding_verified: ownerBindingVerified,
    },
    proof: {
      manifest_status: proofStatus,
      manifest_subject_matches_name: subjectMatches,
    },
    capabilities: {
      mcp: { endpoint: mcpEndpoint, status: mcp.status },
      authority: { endpoint: authorityEndpoint, status: authority.status },
    },
    eligible_for_authority_evaluation: false,
    trusted_principal: null,
    delegated_permissions: null,
    execution_authorized: false,
    notes: [
      "Discovery only; no URLs are fetched and service liveness is unverified.",
      "Verified ownership binding does not establish the trusted principal or delegated permissions.",
      "Independent authenticated authority evaluation requires an out-of-band trust anchor.",
      ...(simulated ? ["SIMULATED profile: advertised endpoints suppressed."] : []),
    ],
  };
}
