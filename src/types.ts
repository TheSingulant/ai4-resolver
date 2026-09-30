/**
 * AI⁴ AgentProfile types for the Phase 2A read-only resolver.
 * Status vocabulary is closed. Callers must not invent values.
 */

export const FIELD_STATUSES = [
  "resolved",
  "declared",
  "verified",
  "unverified",
  "conflict",
  "unavailable",
  "unsupported",
] as const;

export type FieldStatus = (typeof FIELD_STATUSES)[number];

export const BINDING_STATUSES = [
  "declared",
  "verified",
  "unverified",
  "conflict",
  "unavailable",
] as const;

export type BindingStatus = (typeof BINDING_STATUSES)[number];

export const OVERALL_STATUSES = ["name_only", "partial", "complete"] as const;

export type OverallStatus = (typeof OVERALL_STATUSES)[number];

export type ServiceSource = "erc8004.services" | "unstoppable.record" | "both" | "none";

export interface ServiceSlot {
  endpoint: string | null;
  version: string | null;
  source: ServiceSource;
  status: FieldStatus;
  record_keys: string[];
  /** Set for A2A when the well-known agent-card URL is recognized or derived for display. */
  a2a_agent_card_url: string | null;
  /** True when a2a_agent_card_url was derived from a host root. The stored endpoint is unchanged. */
  a2a_agent_card_derived: boolean;
  drift: { erc8004: string | null; unstoppable: string | null } | null;
  notes: string[];
}

export interface OtherService {
  name: string;
  endpoint: string;
  version: string | null;
  source: "erc8004.services" | "unstoppable.record";
  status: FieldStatus;
  notes: string[];
}

export interface PaymentRecord {
  record_key: string;
  address: string;
  family: "crypto" | "token";
  ticker: string | null;
  version: string | null;
  network: string | null;
  token: string | null;
  source: "unstoppable";
  status: FieldStatus;
  notes: string[];
}

export interface AgentProfile {
  schema_version: "ai4.agent-profile.v0";
  name: string;
  simulation: { label: "SIMULATED / NOT ON-CHAIN" } | null;
  resolution: {
    provider: "unstoppable";
    naming_service: "UNS";
    chain: "eip155:137";
    chain_name: "Polygon";
    registry: string;
    proxy_reader: string;
    token_id: string | null;
    namehash: string | null;
    owner: string | null;
    resolver: string | null;
    owner_status: "resolved" | "unavailable" | "unsupported";
    records: Record<string, string>;
    source: "proxy_reader" | "resolution_api" | "profile_api" | "fixture";
    rpc_source: string | null;
    status: FieldStatus;
    notes: string[];
  };
  identity: {
    standard: "ERC-8004" | "none" | "unknown";
    caip19: string | null;
    agent_registry: string | null;
    agent_id: string | null;
    agent_uri: string | null;
    registry_address: string | null;
    chain: string | null;
    nft_owner: string | null;
    pointer_keys: string[];
    agent_wallet: {
      address: string | null;
      source: "erc8004.getAgentWallet" | "none";
      status: "resolved" | "unavailable";
      notes: string[];
    };
    registration_name: string | null;
    status: FieldStatus;
    notes: string[];
  };
  binding: {
    status: BindingStatus;
    rule: "phase-2a-owner-checksum";
    owners_checksum_equal: boolean | null;
    notes: string[];
  };
  wallets: {
    payment: PaymentRecord[];
    status: FieldStatus;
    notes: string[];
  };
  services: {
    catalog_authority: "erc8004" | "unstoppable" | "none";
    mcp: ServiceSlot;
    a2a: ServiceSlot;
    web: ServiceSlot;
    other: OtherService[];
    notes: string[];
  };
  trust: {
    proof: ServiceSlot;
    proof_manifest: {
      status: "unavailable" | "declared" | "verified" | "conflict" | "unsupported";
      uri: string | null;
      final_url: string | null;
      declared_sha256: string | null;
      computed_sha256: string | null;
      schema_version: "ai4.proof-manifest.v1" | null;
      subject_name: string | null;
      domain_binding: {
        rule: "ai4-proof-domain-v0.1";
        name: string;
        namehash: string | null;
        owner: string | null;
        record_keys: ["ai4.proof", "ai4.proof.sha256"];
      };
      notes: string[];
    };
    supported_trust: {
      values: string[];
      status: "declared" | "unavailable" | "conflict";
      notes: string[];
    };
    notes: string[];
  };
  authority: {
    policy: string | null;
    source: ServiceSource;
    status: "declared" | "unavailable" | "unsupported" | "conflict";
    record_keys: string[];
    drift: { erc8004: string | null; unstoppable: string | null } | null;
    notes: string[];
  };
  status: {
    overall: OverallStatus;
    notes: string[];
  };
}

export interface UnsResolution {
  name: string;
  tokenId: string | null;
  namehash: string | null;
  owner: string | null;
  resolver: string | null;
  records: Record<string, string>;
  source: AgentProfile["resolution"]["source"];
  rpcSource: string | null;
  notes: string[];
  found: boolean;
}

export interface ParsedService {
  name: string;
  endpoint: string;
  version: string | null;
}

export interface ParsedRegistration {
  name: string | null;
  services: ParsedService[];
  supportedTrust: string[] | null;
  registrations: Array<{ agentRegistry: string; agentId: string }>;
  legacyEndpointsField: boolean;
}

export interface AgentPointer {
  caip19: string;
  agentRegistry: string;
  agentId: string;
  chainId: string;
  registry: string;
  sourceKeys: string[];
  notes: string[];
}

export type PointerParseResult =
  | { ok: true; pointer: AgentPointer }
  | { ok: false; reason: "absent" }
  | { ok: false; reason: "malformed" | "conflict"; detail: string; sourceKeys: string[] };

export interface ChainIdentityRead {
  agentUri: string | null;
  nftOwner: string | null;
  agentWallet: string | null;
  registration: unknown;
  notes: string[];
  error: string | null;
}

export interface IdentityResolution {
  standard: AgentProfile["identity"]["standard"];
  status: FieldStatus;
  pointer: AgentPointer | null;
  pointerKeys: string[];
  agentUri: string | null;
  nftOwner: string | null;
  agentWallet: string | null;
  agentWalletNotes: string[];
  registration: ParsedRegistration | null;
  supportedTrust: string[] | null;
  bindingStatus: BindingStatus;
  ownersChecksumEqual: boolean | null;
  notes: string[];
}

/** Offline input. Never treated as a live chain result. */
export interface SimulatedFixture {
  label: "SIMULATED / NOT ON-CHAIN";
  name: string;
  uns: {
    owner: string;
    resolver: string;
    records: Record<string, string>;
  };
  erc8004?:
    | {
        owner: string;
        agent_uri: string;
        agent_wallet: string | null;
        registration: unknown;
      }
    | { error: string };
}
