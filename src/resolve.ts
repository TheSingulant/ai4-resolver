/**
 * Read-only orchestration: .ai4 → Unstoppable → optional ERC-8004 → AgentProfile.
 * This module does not sign transactions, write domain records, or register agents.
 */

import type { lookup } from "node:dns/promises";
import { getAddress } from "ethers";
import { parseAgentPointer, readIdentityOnChain, resolveIdentityFromReads } from "./erc8004.js";
import { inspectProofDeclaration, verifyProofDeclaration } from "./manifest.js";
import { normalizeProfile } from "./normalize.js";
import type { AgentPointer, AgentProfile, ChainIdentityRead, SimulatedFixture, UnsResolution } from "./types.js";
import { checksumOrNull, normalizeAi4Name, readUns, unsNamehash, ZERO_ADDRESS } from "./uns.js";

export class ResolveError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ResolveError";
    this.code = code;
  }
}

function applyProofManifestResult(profile: AgentProfile, result: Awaited<ReturnType<typeof verifyProofDeclaration>>): AgentProfile {
  profile.trust.proof_manifest = {
    status: result.status,
    uri: result.uri,
    final_url: result.final_url,
    declared_sha256: result.declared_sha256,
    computed_sha256: result.computed_sha256,
    schema_version: result.manifest?.schema_version ?? null,
    subject_name: result.manifest?.subject.name ?? null,
    domain_binding: profile.trust.proof_manifest.domain_binding,
    notes: result.notes,
  };
  if ((result.status === "conflict" || result.status === "unsupported") && profile.status.overall === "complete") {
    profile.status.overall = "partial";
    profile.status.notes.push("Proof manifest conflict prevents complete status.");
  }
  return profile;
}

export interface ReaderContext {
  signal?: AbortSignal;
}

export interface ResolveOptions {
  fixture?: SimulatedFixture;
  rpcUrl?: string | null;
  udApiKey?: string | null;
  fetchImpl?: typeof fetch;
  /** Replaces only the manifest HTTP exchange after URL and DNS policy. Omitted uses the pinned client. */
  manifestFetchImpl?: typeof fetch;
  rpcUrls?: Record<string, string>;
  unsReader?: (name: string, context?: ReaderContext) => Promise<UnsResolution>;
  identityReader?: (pointer: AgentPointer, context?: ReaderContext) => Promise<ChainIdentityRead>;
  /** Stops leftover resolution work. It does not add a proof status. */
  signal?: AbortSignal;
  /** Hostname lookup for the pinned client (proof manifest and ERC-8004 registration). Omitted uses one abortable resolver per hop. */
  dnsLookup?: typeof lookup;
}

function ensureBudget(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ResolveError("verify_budget", "Verification exceeded its time budget.");
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ResolveError("fixture_invalid", `${label} must be a non-empty string`);
  }
  return value.trim();
}

function requireAddress(value: unknown, label: string): string {
  const text = requireString(value, label);
  try {
    const checksum = getAddress(text);
    if (checksum === ZERO_ADDRESS) throw new Error("zero address");
    return checksum;
  } catch {
    throw new ResolveError("fixture_invalid", `${label} is not a checksummable non-zero address`);
  }
}

/** Strict fixture parse. Missing fields are rejected rather than defaulted. */
export function parseFixture(input: unknown): SimulatedFixture {
  if (!isPlainObject(input)) throw new ResolveError("fixture_invalid", "Fixture is not an object");
  if (input.label !== "SIMULATED / NOT ON-CHAIN") {
    throw new ResolveError(
      "fixture_invalid",
      'Fixture label must be exactly "SIMULATED / NOT ON-CHAIN"',
    );
  }
  const name = normalizeAi4Name(requireString(input.name, "name"));
  if (!isPlainObject(input.uns)) throw new ResolveError("fixture_invalid", "Fixture uns is missing");
  if (!isPlainObject(input.uns.records)) {
    throw new ResolveError("fixture_invalid", "Fixture uns.records is not an object");
  }
  const records: Record<string, string> = {};
  for (const key of Object.keys(input.uns.records).sort()) {
    const raw = input.uns.records[key];
    if (typeof raw !== "string") {
      throw new ResolveError("fixture_invalid", `Fixture record ${key} is not a string`);
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) records[key] = trimmed;
  }
  const fixture: SimulatedFixture = {
    label: "SIMULATED / NOT ON-CHAIN",
    name,
    uns: {
      owner: requireAddress(input.uns.owner, "uns.owner"),
      resolver: requireAddress(input.uns.resolver, "uns.resolver"),
      records,
    },
  };
  if (input.erc8004 !== undefined) {
    if (!isPlainObject(input.erc8004)) {
      throw new ResolveError("fixture_invalid", "Fixture erc8004 is not an object");
    }
    if ("error" in input.erc8004) {
      fixture.erc8004 = { error: requireString(input.erc8004.error, "erc8004.error") };
      if ("registration" in input.erc8004 || "owner" in input.erc8004) {
        throw new ResolveError(
          "fixture_invalid",
          "Fixture erc8004.error cannot be combined with owner or registration",
        );
      }
    } else {
      if (!("agent_wallet" in input.erc8004)) {
        throw new ResolveError(
          "fixture_invalid",
          "Fixture erc8004.agent_wallet is required (use null when unset). It is not defaulted to the owner.",
        );
      }
      const wallet = input.erc8004.agent_wallet;
      fixture.erc8004 = {
        owner: requireAddress(input.erc8004.owner, "erc8004.owner"),
        agent_uri: requireString(input.erc8004.agent_uri, "erc8004.agent_uri"),
        agent_wallet: wallet === null ? null : requireAddress(wallet, "erc8004.agent_wallet"),
        registration: input.erc8004.registration,
      };
      if (input.erc8004.registration === undefined) {
        throw new ResolveError("fixture_invalid", "Fixture erc8004.registration is required");
      }
    }
  }
  return fixture;
}

function unsFromFixture(fixture: SimulatedFixture): UnsResolution {
  const name = normalizeAi4Name(fixture.name);
  const hashed = unsNamehash(name);
  const owner = checksumOrNull(fixture.uns.owner);
  return {
    name,
    tokenId: hashed.decimal,
    namehash: hashed.hex,
    owner,
    resolver: checksumOrNull(fixture.uns.resolver),
    records: fixture.uns.records,
    source: "fixture",
    rpcSource: null,
    found: owner !== null,
    notes: [
      "SIMULATED / NOT ON-CHAIN. These records were supplied by a fixture. No Polygon call was made.",
    ],
  };
}

function chainFromFixture(fixture: SimulatedFixture): ChainIdentityRead {
  const erc = fixture.erc8004;
  if (!erc) {
    return {
      agentUri: null,
      nftOwner: null,
      agentWallet: null,
      registration: null,
      notes: [],
      error: "Fixture declares a pointer but no erc8004 result. Refusing to invent chain data.",
    };
  }
  if ("error" in erc) {
    return {
      agentUri: null,
      nftOwner: null,
      agentWallet: null,
      registration: null,
      notes: ["SIMULATED / NOT ON-CHAIN. Registration failure injected by the fixture."],
      error: erc.error,
    };
  }
  return {
    agentUri: erc.agent_uri,
    nftOwner: erc.owner,
    agentWallet: erc.agent_wallet,
    registration: erc.registration,
    notes: ["SIMULATED / NOT ON-CHAIN. Identity fields were supplied by the fixture. No registry call was made."],
    error: null,
  };
}

export async function resolveAgent(name: string, options: ResolveOptions = {}): Promise<AgentProfile> {
  ensureBudget(options.signal);
  const normalized = normalizeAi4Name(name);
  if (options.fixture) {
    if (normalizeAi4Name(options.fixture.name) !== normalized) {
      throw new ResolveError("fixture_name", `Fixture name ${options.fixture.name} does not match ${normalized}`);
    }
    const uns = unsFromFixture(options.fixture);
    const parsed = parseAgentPointer(uns.records);
    if (options.fixture.erc8004 && !parsed.ok) {
      throw new ResolveError(
        "fixture_unbound",
        "Fixture includes erc8004 data but the name has no usable pointer. Refusing to attach an identity the name does not declare.",
      );
    }
    if (parsed.ok && !options.fixture.erc8004) {
      throw new ResolveError(
        "fixture_incomplete",
        "Fixture pointer has no erc8004 result. Refusing to invent a registry response.",
      );
    }
    const chain = parsed.ok ? chainFromFixture(options.fixture) : null;
    const identity = resolveIdentityFromReads(uns.owner, parsed, chain);
    const profile = normalizeProfile({ uns, identity, simulation: true });
    return applyProofManifestResult(profile, inspectProofDeclaration(normalized, uns.records));
  }

  const uns = options.unsReader
    ? await options.unsReader(normalized, { signal: options.signal })
    : await readUns(normalized, {
        rpcUrl: options.rpcUrl,
        udApiKey: options.udApiKey,
        fetchImpl: options.fetchImpl,
        signal: options.signal,
      });
  ensureBudget(options.signal);
  if (uns.name !== normalized) {
    throw new ResolveError("name_mismatch", "UNS reader returned a different name");
  }
  if (!uns.found || !uns.owner) {
    throw new ResolveError("not_found", `${normalized} is not a registered .ai4 name`);
  }
  const parsed = parseAgentPointer(uns.records);
  const chain = parsed.ok
    ? options.identityReader
      ? await options.identityReader(parsed.pointer, { signal: options.signal })
      : await readIdentityOnChain(parsed.pointer, {
          polygonRpcUrl: options.rpcUrl,
          rpcUrls: options.rpcUrls,
          fetchImpl: options.fetchImpl,
          signal: options.signal,
          dnsLookup: options.dnsLookup,
        })
    : null;
  ensureBudget(options.signal);
  const identity = resolveIdentityFromReads(uns.owner, parsed, chain);
  const profile = normalizeProfile({ uns, identity, simulation: false });
  // Proof manifests use the pinned HTTPS client unless manifestFetchImpl is set.
  // options.fetchImpl stays on UNS and ERC-8004 reads and is not forwarded here.
  const proofManifest = await verifyProofDeclaration(normalized, uns.records, options.manifestFetchImpl, {
    owner: uns.owner,
    signal: options.signal,
    dnsLookup: options.dnsLookup,
  });
  return applyProofManifestResult(profile, proofManifest);
}

export { parseAgentPointer, PHASE_2A_BINDING_RULE } from "./erc8004.js";
export { normalizeAi4Name, PROBE_KEYS, PROXY_READER, UNS_REGISTRY } from "./uns.js";

export { AI4_PROOF_RECORD, AI4_PROOF_SHA256_RECORD, inspectProofDeclaration, verifyProofDeclaration } from "./manifest.js";
