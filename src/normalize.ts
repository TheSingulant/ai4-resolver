/**
 * Records + ERC-8004 reads → AgentProfile.
 * Does not invent endpoints, wallets, or trust claims.
 */

import { getAddress } from "ethers";
import type {
  AgentProfile,
  FieldStatus,
  IdentityResolution,
  OtherService,
  ParsedService,
  PaymentRecord,
  ServiceSlot,
  ServiceSource,
  UnsResolution,
} from "./types.js";
import { PHASE_2A_BINDING_RULE } from "./erc8004.js";
import { PROXY_READER, UNS_REGISTRY } from "./uns.js";

const UD_KEYS = {
  mcp: ["agent.endpoint.mcp", "agent-endpoint[mcp]"],
  a2a: ["agent.endpoint.a2a", "agent-endpoint[a2a]"],
  web: ["agent.endpoint.web", "agent-endpoint[web]"],
  proof: ["agent.endpoint.proof", "agent-endpoint[proof]"],
  authority: ["agent.endpoint.authority", "agent-endpoint[authority]"],
} as const;

type SlotName = keyof typeof UD_KEYS;

const EMPTY_SLOT_NOTES = "No endpoint in the ERC-8004 catalog or on the name.";

export function emptyService(notes: string[] = [EMPTY_SLOT_NOTES]): ServiceSlot {
  return {
    endpoint: null,
    version: null,
    source: "none",
    status: "unavailable",
    record_keys: [],
    a2a_agent_card_url: null,
    a2a_agent_card_derived: false,
    drift: null,
    notes,
  };
}

interface UdHit {
  endpoint: string;
  keys: string[];
  conflict: boolean;
}

function readUd(records: Record<string, string>, keys: readonly string[]): UdHit | null {
  const found = keys.filter((key) => records[key] !== undefined && records[key].trim().length > 0);
  if (found.length === 0) return null;
  const values = new Set(found.map((key) => records[key].trim()));
  if (values.size > 1) {
    return { endpoint: "", keys: [...found].sort(), conflict: true };
  }
  return { endpoint: records[found[0]].trim(), keys: [...found].sort(), conflict: false };
}

interface ErcHit {
  service: ParsedService | null;
  conflict: boolean;
}

function readErc(services: ParsedService[] | null, name: string): ErcHit {
  if (!services) return { service: null, conflict: false };
  const matches = services.filter((service) => service.name.toLowerCase() === name);
  if (matches.length === 0) return { service: null, conflict: false };
  const endpoints = new Set(matches.map((service) => service.endpoint));
  const versions = new Set(matches.map((service) => service.version ?? ""));
  if (endpoints.size > 1 || versions.size > 1) return { service: null, conflict: true };
  return { service: matches[0] ?? null, conflict: false };
}

export function a2aCardDisplay(endpoint: string | null): {
  url: string | null;
  derived: boolean;
  notes: string[];
} {
  if (!endpoint) return { url: null, derived: false, notes: [] };
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return {
      url: null,
      derived: false,
      notes: ["A2A endpoint is not an absolute URL. No agent-card URL was derived."],
    };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return {
      url: null,
      derived: false,
      notes: ["A2A endpoint is not an http(s) URL. No agent-card URL was derived."],
    };
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/.well-known/agent-card.json") {
    return {
      url: endpoint,
      derived: false,
      notes: ["A2A endpoint matches the /.well-known/agent-card.json convention."],
    };
  }
  if (path === "/.well-known/agent.json") {
    return {
      url: endpoint,
      derived: false,
      notes: ["A2A endpoint is the legacy /.well-known/agent.json path. It was not rewritten."],
    };
  }
  if (path === "/" && url.search.length === 0 && url.hash.length === 0) {
    return {
      url: `${url.origin}/.well-known/agent-card.json`,
      derived: true,
      notes: [
        "A2A display URL is the well-known agent card derived from the host root. The stored endpoint was not changed.",
      ],
    };
  }
  return {
    url: null,
    derived: false,
    notes: ["A2A endpoint is not the well-known agent card. No card URL was invented."],
  };
}

function withA2a(slot: ServiceSlot, kind: SlotName): ServiceSlot {
  if (kind !== "a2a") return slot;
  const card = a2aCardDisplay(slot.endpoint);
  return {
    ...slot,
    a2a_agent_card_url: card.url,
    a2a_agent_card_derived: card.derived,
    notes: [...slot.notes, ...card.notes],
  };
}

function mergeSlot(kind: SlotName, erc: ErcHit, ud: UdHit | null, identityAccepted: boolean): ServiceSlot {
  const notes: string[] = [];
  const ercEndpoint = erc.service?.endpoint ?? null;
  if (erc.conflict) {
    notes.push(`ERC-8004 lists more than one ${kind} service and they do not agree. None was selected.`);
    return withA2a(
      {
        ...emptyService(notes),
        status: "conflict",
        record_keys: ud?.keys ?? [],
      },
      kind,
    );
  }
  if (ud?.conflict) {
    notes.push(`Unstoppable ${kind} mirror keys disagree. No mirror was selected.`);
    notes.push(`Disagreeing keys: ${ud.keys.join(", ")}.`);
    if (ercEndpoint) {
      notes.push("ERC-8004 remains the catalog value.");
      return withA2a(
        {
          endpoint: ercEndpoint,
          version: erc.service?.version ?? null,
          source: "erc8004.services",
          status: "conflict",
          record_keys: ud.keys,
          a2a_agent_card_url: null,
          a2a_agent_card_derived: false,
          drift: { erc8004: ercEndpoint, unstoppable: null },
          notes,
        },
        kind,
      );
    }
    return withA2a(
      {
        ...emptyService(notes),
        status: "conflict",
        record_keys: ud.keys,
      },
      kind,
    );
  }
  const udEndpoint = ud?.endpoint ?? null;
  if (ercEndpoint && udEndpoint && ercEndpoint !== udEndpoint) {
    return withA2a(
      {
        endpoint: ercEndpoint,
        version: erc.service?.version ?? null,
        source: "erc8004.services",
        status: "conflict",
        record_keys: ud?.keys ?? [],
        a2a_agent_card_url: null,
        a2a_agent_card_derived: false,
        drift: { erc8004: ercEndpoint, unstoppable: udEndpoint },
        notes: [
          "ERC-8004 is authoritative for this service. The Unstoppable mirror disagrees and was not substituted.",
          `Mirror keys: ${(ud?.keys ?? []).join(", ")}.`,
        ],
      },
      kind,
    );
  }
  if (ercEndpoint && udEndpoint) {
    return withA2a(
      {
        endpoint: ercEndpoint,
        version: erc.service?.version ?? null,
        source: "both",
        status: "resolved",
        record_keys: ud?.keys ?? [],
        a2a_agent_card_url: null,
        a2a_agent_card_derived: false,
        drift: null,
        notes: ["ERC-8004 service and Unstoppable mirror match exactly."],
      },
      kind,
    );
  }
  if (ercEndpoint) {
    return withA2a(
      {
        endpoint: ercEndpoint,
        version: erc.service?.version ?? null,
        source: "erc8004.services",
        status: "resolved",
        record_keys: [],
        a2a_agent_card_url: null,
        a2a_agent_card_derived: false,
        drift: null,
        notes: ["Endpoint from the ERC-8004 registration file. URL liveness was not checked."],
      },
      kind,
    );
  }
  if (udEndpoint) {
    notes.push(
      identityAccepted
        ? "Unstoppable mirror only. Not listed in the accepted ERC-8004 catalog."
        : "Declared on the .ai4 name. No accepted ERC-8004 catalog confirms it.",
    );
    notes.push("The endpoint was not fetched.");
    return withA2a(
      {
        endpoint: udEndpoint,
        version: null,
        source: "unstoppable.record",
        status: "declared",
        record_keys: ud?.keys ?? [],
        a2a_agent_card_url: null,
        a2a_agent_card_derived: false,
        drift: null,
        notes,
      },
      kind,
    );
  }
  return withA2a(emptyService(), kind);
}

function legacyWeb(records: Record<string, string>): ServiceSlot | null {
  const ipfsHtml = records["ipfs.html.value"];
  const dweb = records["dweb.ipfs.hash"];
  const redirect = records["browser.redirect_url"];
  if (ipfsHtml && dweb && ipfsHtml !== dweb) {
    return {
      ...emptyService([
        "ipfs.html.value and dweb.ipfs.hash disagree. Neither was selected as the website.",
      ]),
      status: "conflict",
      record_keys: ["dweb.ipfs.hash", "ipfs.html.value"],
    };
  }
  const hash = dweb ?? ipfsHtml;
  if (hash) {
    const keys = [dweb ? "dweb.ipfs.hash" : null, ipfsHtml ? "ipfs.html.value" : null].filter(
      (key): key is string => key !== null,
    );
    return {
      endpoint: `ipfs://${hash}`,
      version: null,
      source: "unstoppable.record",
      status: "resolved",
      record_keys: keys.sort(),
      a2a_agent_card_url: null,
      a2a_agent_card_derived: false,
      drift: null,
      notes: [
        "Legacy or DWeb website hash from Unstoppable. This is not an ERC-8004 web service and not an https agent endpoint.",
      ],
    };
  }
  if (redirect) {
    return {
      endpoint: redirect,
      version: null,
      source: "unstoppable.record",
      status: "declared",
      record_keys: ["browser.redirect_url"],
      a2a_agent_card_url: null,
      a2a_agent_card_derived: false,
      drift: null,
      notes: ["browser.redirect_url from Unstoppable. Not an ERC-8004 web service."],
    };
  }
  return null;
}

const CRYPTO_VERSION = /^crypto\.([A-Za-z0-9]+)\.version\.([A-Za-z0-9]+)\.address$/;
const CRYPTO_SIMPLE = /^crypto\.([A-Za-z0-9]+)\.address$/;
const TOKEN_3 = /^token\.([A-Za-z0-9]+)\.([A-Za-z0-9]+)\.([A-Za-z0-9]+)\.address$/;
const TOKEN_2 = /^token\.([A-Za-z0-9]+)\.([A-Za-z0-9]+)\.address$/;
const TOKEN_1 = /^token\.([A-Za-z0-9]+)\.address$/;

export function parsePaymentRecords(records: Record<string, string>): PaymentRecord[] {
  const payments: PaymentRecord[] = [];
  for (const recordKey of Object.keys(records).sort()) {
    const raw = records[recordKey];
    if (!raw || raw.trim().length === 0) continue;
    const parsed = parsePaymentKey(recordKey);
    if (!parsed) continue;
    const notes: string[] = [];
    let address = raw.trim();
    if (looksEvm(address)) {
      address = getAddress(address);
    } else if (parsed.expectsEvm) {
      notes.push("Value does not match the documented 0x address format. It is shown as stored.");
    }
    payments.push({
      record_key: recordKey,
      address,
      family: parsed.family,
      ticker: parsed.ticker,
      version: parsed.version,
      network: parsed.network,
      token: parsed.token,
      source: "unstoppable",
      status: "resolved",
      notes,
    });
  }
  return payments;
}

function looksEvm(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

function parsePaymentKey(recordKey: string): {
  family: "crypto" | "token";
  ticker: string | null;
  version: string | null;
  network: string | null;
  token: string | null;
  expectsEvm: boolean;
} | null {
  const version = CRYPTO_VERSION.exec(recordKey);
  if (version) {
    return {
      family: "crypto",
      ticker: version[1] ?? null,
      version: version[2] ?? null,
      network: null,
      token: null,
      expectsEvm: (version[2] ?? "").toUpperCase() === "ERC20",
    };
  }
  const simple = CRYPTO_SIMPLE.exec(recordKey);
  if (simple) {
    const ticker = simple[1] ?? null;
    return {
      family: "crypto",
      ticker,
      version: null,
      network: null,
      token: null,
      expectsEvm: (ticker ?? "").toUpperCase() === "ETH",
    };
  }
  const token3 = TOKEN_3.exec(recordKey);
  if (token3) {
    return {
      family: "token",
      ticker: null,
      version: null,
      network: token3[2] ?? null,
      token: token3[3] ?? null,
      expectsEvm: (token3[1] ?? "").toUpperCase() === "EVM",
    };
  }
  const token2 = TOKEN_2.exec(recordKey);
  if (token2) {
    return {
      family: "token",
      ticker: null,
      version: null,
      network: token2[2] ?? null,
      token: null,
      expectsEvm: (token2[1] ?? "").toUpperCase() === "EVM",
    };
  }
  const token1 = TOKEN_1.exec(recordKey);
  if (token1) {
    return {
      family: "token",
      ticker: null,
      version: null,
      network: null,
      token: null,
      expectsEvm: (token1[1] ?? "").toUpperCase() === "EVM",
    };
  }
  return null;
}

function paymentAddress(payments: PaymentRecord[], key: string): string | null {
  return payments.find((payment) => payment.record_key === key)?.address ?? null;
}

function walletNotes(payments: PaymentRecord[]): { status: FieldStatus; notes: string[] } {
  const notes = [
    "Payment addresses come from Unstoppable crypto.* and token.* records. They are not identity.agent_wallet and they are not spending authority.",
  ];
  if (payments.length === 0) {
    return {
      status: "unavailable",
      notes: [...notes, "No crypto.* or token.* payment records in the resolved record map."],
    };
  }
  const pairs: Array<[string, string]> = [
    ["crypto.ETH.address", "token.EVM.ETH.address"],
    ["crypto.SOL.address", "token.SOL.address"],
  ];
  let conflict = false;
  for (const [left, right] of pairs) {
    const a = paymentAddress(payments, left);
    const b = paymentAddress(payments, right);
    if (a && b && a !== b) {
      conflict = true;
      notes.push(`${left} and ${right} disagree. Both are listed. Neither was chosen.`);
    }
  }
  return { status: conflict ? "conflict" : "resolved", notes };
}

function otherServices(services: ParsedService[] | null): OtherService[] {
  if (!services) return [];
  const lifted = new Set(["mcp", "a2a", "web", "proof", "authority"]);
  const rows: OtherService[] = [];
  for (const service of services) {
    if (lifted.has(service.name.toLowerCase())) continue;
    rows.push({
      name: service.name,
      endpoint: service.endpoint,
      version: service.version,
      source: "erc8004.services",
      status: "resolved",
      notes: [
        "Advertised service kept as published. It is not a Phase 2A binding check and it was not fetched.",
      ],
    });
  }
  rows.sort((a, b) => (a.name === b.name ? (a.endpoint < b.endpoint ? -1 : 1) : a.name < b.name ? -1 : 1));
  return rows;
}

function explicitAgentKeys(records: Record<string, string>): boolean {
  return Object.values(UD_KEYS).some((keys) => keys.some((key) => records[key] !== undefined));
}

function slotConflict(slot: ServiceSlot): boolean {
  return slot.status === "conflict";
}

export function normalizeProfile(input: {
  uns: UnsResolution;
  identity: IdentityResolution;
  simulation: boolean;
}): AgentProfile {
  const { uns, identity } = input;
  const identityAccepted = identity.registration !== null && identity.bindingStatus !== "conflict";
  const ercServices = identity.registration?.services ?? null;
  const mcp = mergeSlot("mcp", readErc(ercServices, "mcp"), readUd(uns.records, UD_KEYS.mcp), identityAccepted);
  const a2a = mergeSlot("a2a", readErc(ercServices, "a2a"), readUd(uns.records, UD_KEYS.a2a), identityAccepted);
  let web = mergeSlot("web", readErc(ercServices, "web"), readUd(uns.records, UD_KEYS.web), identityAccepted);
  if (web.status === "unavailable") {
    const legacy = legacyWeb(uns.records);
    if (legacy) web = legacy;
  } else if (uns.records["ipfs.html.value"] || uns.records["dweb.ipfs.hash"]) {
    web = {
      ...web,
      notes: [
        ...web.notes,
        "An IPFS website hash is also set on the name and was not substituted for this web endpoint.",
      ],
    };
  }
  const proof = mergeSlot(
    "proof",
    readErc(ercServices, "proof"),
    readUd(uns.records, UD_KEYS.proof),
    identityAccepted,
  );
  const authorityHit = mergeSlot(
    "authority",
    readErc(ercServices, "authority"),
    readUd(uns.records, UD_KEYS.authority),
    identityAccepted,
  );
  const payments = parsePaymentRecords(uns.records);
  const wallets = walletNotes(payments);
  const catalog: AgentProfile["services"]["catalog_authority"] = identityAccepted
    ? "erc8004"
    : explicitAgentKeys(uns.records)
      ? "unstoppable"
      : "none";

  const serviceNotes = [
    "MCP endpoints are only those explicitly published. No /.well-known MCP URI is invented.",
    "When an ERC-8004 registration is accepted, its services[] catalog is authoritative over Unstoppable mirrors.",
  ];
  if (!identityAccepted && identity.pointer) {
    serviceNotes.push("ERC-8004 services were not applied because the registration was not accepted.");
  }

  const trustNotes = [
    "Proof is an evidence service. It is not identity and it is not a safety verdict.",
    "supportedTrust values are declarations only. They are not verified.",
  ];
  const supportedStatus: AgentProfile["trust"]["supported_trust"]["status"] =
    identity.registration && identity.supportedTrust
      ? "declared"
      : identity.registration && identity.supportedTrust === null
        ? "unavailable"
        : "unavailable";
  const supportedNotes =
    identity.supportedTrust === null
      ? ["No supportedTrust array in an accepted registration file."]
      : ["Declared by the registration file. Presence is not verification of any trust model."];

  const authorityNotes = [
    "Authority is a declared policy endpoint. It is not identity, not safety, and not production authorization.",
    ...authorityHit.notes,
  ];
  let authorityStatus: AgentProfile["authority"]["status"] = "unavailable";
  if (authorityHit.status === "conflict") authorityStatus = "conflict";
  else if (authorityHit.endpoint) authorityStatus = "declared";

  const conflicts =
    identity.bindingStatus === "conflict" ||
    wallets.status === "conflict" ||
    [mcp, a2a, web, proof].some(slotConflict) ||
    authorityStatus === "conflict";

  const hasAuthoritativeService =
    identityAccepted &&
    (
      [
        [mcp, "mcp"],
        [a2a, "a2a"],
        [web, "web"],
      ] as const
    ).some(([slot]) => slot.endpoint && (slot.source === "erc8004.services" || slot.source === "both") && slot.status === "resolved");

  let overall: AgentProfile["status"]["overall"] = "partial";
  if (
    uns.found &&
    identity.status === "unavailable" &&
    identity.bindingStatus === "unavailable" &&
    payments.length === 0 &&
    !explicitAgentKeys(uns.records)
  ) {
    overall = "name_only";
  } else if (identity.bindingStatus === "verified" && !conflicts && hasAuthoritativeService) {
    overall = "complete";
  }

  const statusNotes = [
    "Identity is not trust. Unstoppable names the agent. ERC-8004 identifies the NFT. MCP and A2A are service discovery. Proof is evidence. Authority is declared policy. A wallet is not authorization to spend.",
  ];
  if (input.simulation) statusNotes.unshift("SIMULATED / NOT ON-CHAIN. This profile was not read from Polygon or an Identity Registry.");
  if (overall === "name_only") {
    statusNotes.push("The name resolves. No payment records and no ERC-8004 pointer were present. A legacy website hash, if any, does not upgrade this to a linked agent.");
  }

  const resolutionNotes = [...uns.notes];
  if (!uns.found) resolutionNotes.push("Name is not registered.");

  return {
    schema_version: "ai4.agent-profile.v0",
    name: uns.name,
    simulation: input.simulation ? { label: "SIMULATED / NOT ON-CHAIN" } : null,
    resolution: {
      provider: "unstoppable",
      naming_service: "UNS",
      chain: "eip155:137",
      chain_name: "Polygon",
      registry: UNS_REGISTRY,
      proxy_reader: PROXY_READER,
      token_id: uns.tokenId,
      namehash: uns.namehash,
      owner: uns.owner,
      resolver: uns.resolver,
      owner_status: uns.found ? "resolved" : "unavailable",
      records: uns.records,
      source: uns.source,
      rpc_source: uns.rpcSource,
      status: uns.found ? "resolved" : "unavailable",
      notes: resolutionNotes,
    },
    identity: {
      standard: identity.standard,
      caip19: identity.pointer?.caip19 ?? null,
      agent_registry: identity.pointer?.agentRegistry ?? null,
      agent_id: identity.pointer?.agentId ?? null,
      agent_uri: identity.agentUri,
      registry_address: identity.pointer?.registry ?? null,
      chain: identity.pointer ? `eip155:${identity.pointer.chainId}` : null,
      nft_owner: identity.nftOwner,
      pointer_keys: [...identity.pointerKeys].sort(),
      agent_wallet: {
        address: identity.agentWallet,
        source: identity.agentWallet ? "erc8004.getAgentWallet" : "none",
        status: identity.agentWallet ? "resolved" : "unavailable",
        notes: identity.agentWallet
          ? identity.agentWalletNotes
          : ["No agent wallet was read. Payment records were not copied here."],
      },
      registration_name: identity.registration?.name ?? null,
      status: identity.status,
      notes: identity.notes,
    },
    binding: {
      status: identity.bindingStatus,
      rule: "phase-2a-owner-checksum",
      owners_checksum_equal: identity.ownersChecksumEqual,
      notes:
        identity.bindingStatus === "unavailable"
          ? ["Binding is not applicable without an ERC-8004 pointer.", PHASE_2A_BINDING_RULE]
          : [...identity.notes, PHASE_2A_BINDING_RULE],
    },
    wallets: {
      payment: payments,
      status: wallets.status,
      notes: wallets.notes,
    },
    services: {
      catalog_authority: catalog,
      mcp,
      a2a,
      web,
      other: otherServices(identityAccepted ? ercServices : null),
      notes: serviceNotes,
    },
    trust: {
      proof,
      proof_manifest: {
        status: "unavailable",
        uri: null,
        final_url: null,
        declared_sha256: null,
        computed_sha256: null,
        schema_version: null,
        subject_name: null,
        domain_binding: {
          rule: "ai4-proof-domain-v0.1",
          name: uns.name,
          namehash: uns.namehash,
          owner: uns.owner,
          record_keys: ["ai4.proof", "ai4.proof.sha256"],
        },
        notes: ["No AI⁴ proof manifest verification has been applied yet."],
      },
      supported_trust: {
        values: identity.supportedTrust ? [...identity.supportedTrust] : [],
        status: supportedStatus,
        notes: supportedNotes,
      },
      notes: trustNotes,
    },
    authority: {
      policy: authorityHit.endpoint,
      source: authorityHit.source as ServiceSource,
      status: authorityStatus,
      record_keys: authorityHit.record_keys,
      drift: authorityHit.drift,
      notes: authorityNotes,
    },
    status: {
      overall,
      notes: statusNotes,
    },
  };
}
