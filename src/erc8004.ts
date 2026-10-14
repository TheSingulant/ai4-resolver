/**
 * ERC-8004 pointer parsing and registration binding.
 * Read-only. Does not call register, setAgentURI, or setAgentWallet.
 */

import { Interface, getAddress } from "ethers";
import { attemptSignal } from "./deadline.js";
import { openJsonRpcProvider } from "./rpc-transport.js";
import { isJsonMediaType, safeFetchJsonBytes, type SafeFetchOptions } from "./safe-fetch.js";
import type {
  AgentPointer,
  BindingStatus,
  ChainIdentityRead,
  IdentityResolution,
  ParsedRegistration,
  ParsedService,
  PointerParseResult,
} from "./types.js";
import { ZERO_ADDRESS } from "./uns.js";

export const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

/** Documented CREATE2 addresses from erc-8004-contracts. Liveness is not assumed here. */
export const DOCUMENTED_IDENTITY_MAINNET = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
export const DOCUMENTED_IDENTITY_TESTNET = "0x8004A818BFB912233c491871b3d84c89A494BD9e";

export const PHASE_2A_BINDING_RULE = [
  "Phase 2A binding rule (phase-2a-owner-checksum):",
  "1. No pointer → identity unavailable; binding unavailable (not applicable).",
  "2. Pointer present but the registration cannot be fetched, is malformed, or registrations[] does not bind that registry and agentId → conflict.",
  "3. Pointer plus a valid registrations[] binding, but the .ai4 UNS owner is not checksum-equal to Identity ownerOf(agentId) → unverified.",
  "4. Pointer plus a valid registrations[] binding and checksum-equal owners → verified.",
  "5. Domain verification via registration services or a signed attestation is not applied.",
  "Checksum-equal owners are necessary for verified and are not sufficient for trust. Both objects existing is not enough.",
].join(" ");

const CANONICAL_KEY = "agent.erc8004";
const REGISTRY_KEY = "agent.erc8004.registry";
const ID_KEY = "agent.erc8004.id";
const ALT_REGISTRY_KEY = "agentRegistry";
const ALT_ID_KEY = "agentId";

const CAIP19 =
  /^(?<ns>[a-z0-9]{3,8}):(?<ref>[-a-zA-Z0-9]{1,32})\/(?<assetNs>[a-z0-9]{3,8}):(?<account>0x[0-9a-fA-F]{40})\/(?<tokenId>0|[1-9][0-9]*)$/;
const CAIP10 =
  /^(?<ns>[a-z0-9]{3,8}):(?<ref>[-a-zA-Z0-9]{1,32}):(?<account>0x[0-9a-fA-F]{40})$/;
const DECIMAL_ID = /^(0|[1-9][0-9]*)$/;

const IDENTITY_ABI = [
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
];

const identityInterface = new Interface(IDENTITY_ABI);

function scrubRpc(message: string, rpcUrl: string): string {
  return message.split(rpcUrl).join("[redacted-rpc]").slice(0, 300);
}

const PUBLIC_RPC_BY_CHAIN: Record<string, string> = {
  "1": "https://ethereum-rpc.publicnode.com",
  "10": "https://mainnet.optimism.io",
  "137": "https://polygon-rpc.com",
  "8453": "https://mainnet.base.org",
  "42161": "https://arb1.arbitrum.io/rpc",
  "11155111": "https://ethereum-sepolia-rpc.publicnode.com",
  "11155420": "https://sepolia.optimism.io",
  "84532": "https://sepolia.base.org",
  "80002": "https://rpc-amoy.polygon.technology",
};

export function rpcUrlForChain(
  chainId: string,
  overrides?: { polygonRpcUrl?: string | null; rpcUrls?: Record<string, string> },
): string | null {
  if (overrides?.rpcUrls?.[chainId]) return overrides.rpcUrls[chainId] ?? null;
  if (chainId === "137" && overrides?.polygonRpcUrl) return overrides.polygonRpcUrl;
  return PUBLIC_RPC_BY_CHAIN[chainId] ?? null;
}

function recordValue(records: Record<string, string>, key: string): string | undefined {
  const value = records[key];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function checksumAddress(account: string): string {
  const checksum = getAddress(account);
  if (checksum === ZERO_ADDRESS) {
    throw new Error("registry address is the zero address");
  }
  return checksum;
}

function decimalChain(ref: string): string {
  if (!DECIMAL_ID.test(ref)) {
    throw new Error(`chain reference ${ref} is not a decimal chain id`);
  }
  return ref;
}

export function formatPointer(chainId: string, registry: string, agentId: string): AgentPointer {
  const address = checksumAddress(registry);
  const id = decimalChain(agentId);
  const chain = decimalChain(chainId);
  return {
    caip19: `eip155:${chain}/erc721:${address}/${id}`,
    agentRegistry: `eip155:${chain}:${address}`,
    agentId: id,
    chainId: chain,
    registry: address,
    sourceKeys: [],
    notes: [],
  };
}

function parseCaip19(value: string): AgentPointer {
  const match = CAIP19.exec(value);
  if (!match?.groups) throw new Error("not a CAIP-19 NFT id");
  if (match.groups.ns !== "eip155") throw new Error("namespace is not eip155");
  if (match.groups.assetNs !== "erc721") throw new Error("asset namespace is not erc721");
  return formatPointer(match.groups.ref, match.groups.account, match.groups.tokenId);
}

function parseCaip10AndId(registry: string, agentId: string): AgentPointer {
  const match = CAIP10.exec(registry);
  if (!match?.groups) throw new Error("registry is not a CAIP-10 string");
  if (match.groups.ns !== "eip155") throw new Error("registry namespace is not eip155");
  if (!DECIMAL_ID.test(agentId)) throw new Error("agent id is not a canonical decimal");
  return formatPointer(match.groups.ref, match.groups.account, agentId);
}

function samePointer(left: AgentPointer, right: AgentPointer): boolean {
  return (
    left.chainId === right.chainId &&
    left.registry === right.registry &&
    left.agentId === right.agentId
  );
}

export function parseAgentPointer(records: Record<string, string>): PointerParseResult {
  const canonical = recordValue(records, CANONICAL_KEY);
  const splitRegistry = recordValue(records, REGISTRY_KEY);
  const splitId = recordValue(records, ID_KEY);
  const altRegistry = recordValue(records, ALT_REGISTRY_KEY);
  const altId = recordValue(records, ALT_ID_KEY);
  const present: string[] = [];
  if (canonical) present.push(CANONICAL_KEY);
  if (splitRegistry) present.push(REGISTRY_KEY);
  if (splitId) present.push(ID_KEY);
  if (altRegistry) present.push(ALT_REGISTRY_KEY);
  if (altId) present.push(ALT_ID_KEY);
  if (present.length === 0) return { ok: false, reason: "absent" };

  const partial =
    (splitRegistry !== undefined) !== (splitId !== undefined) ||
    (altRegistry !== undefined) !== (altId !== undefined);
  if (partial) {
    return {
      ok: false,
      reason: "malformed",
      detail: "Identity pointer is missing its pair (registry without id, or id without registry).",
      sourceKeys: present,
    };
  }

  let parsed: AgentPointer | undefined;
  const notes: string[] = [];
  try {
    if (canonical) {
      parsed = parseCaip19(canonical);
      parsed.sourceKeys.push(CANONICAL_KEY);
    }
    if (splitRegistry && splitId) {
      const split = parseCaip10AndId(splitRegistry, splitId);
      split.sourceKeys.push(REGISTRY_KEY, ID_KEY);
      if (!parsed) {
        parsed = split;
        notes.push(
          "Pointer read from agent.erc8004.registry + agent.erc8004.id. The canonical Phase 2B key is the single CAIP-19 record agent.erc8004.",
        );
      } else if (!samePointer(parsed, split)) {
        return {
          ok: false,
          reason: "conflict",
          detail: "agent.erc8004 disagrees with agent.erc8004.registry + agent.erc8004.id.",
          sourceKeys: present,
        };
      } else {
        parsed.sourceKeys.push(REGISTRY_KEY, ID_KEY);
      }
    }
    if (altRegistry && altId) {
      const alt = parseCaip10AndId(altRegistry, altId);
      alt.sourceKeys.push(ALT_REGISTRY_KEY, ALT_ID_KEY);
      if (!parsed) {
        parsed = alt;
        notes.push(
          "Pointer read from agentRegistry + agentId. The canonical Phase 2B key is the single CAIP-19 record agent.erc8004.",
        );
      } else if (!samePointer(parsed, alt)) {
        return {
          ok: false,
          reason: "conflict",
          detail: "agentRegistry + agentId disagrees with the other identity pointer records.",
          sourceKeys: present,
        };
      } else {
        parsed.sourceKeys.push(ALT_REGISTRY_KEY, ALT_ID_KEY);
      }
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "malformed", detail, sourceKeys: present };
  }
  if (!parsed) {
    return { ok: false, reason: "malformed", detail: "Identity pointer could not be parsed.", sourceKeys: present };
  }
  parsed.notes = notes;
  parsed.sourceKeys = [...new Set(parsed.sourceKeys)].sort();
  return { ok: true, pointer: parsed };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAgentId(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) throw new Error("agentId is not a non-negative integer");
    return String(value);
  }
  if (typeof value === "string") {
    if (!DECIMAL_ID.test(value)) throw new Error("agentId string is not a canonical decimal");
    return value;
  }
  throw new Error("agentId is not a number or decimal string");
}

export function normalizeAgentRegistry(value: string): { chainId: string; registry: string; caip10: string } {
  const match = CAIP10.exec(value.trim());
  if (!match?.groups) throw new Error("agentRegistry is not CAIP-10 shaped");
  if (match.groups.ns !== "eip155") throw new Error("agentRegistry namespace is not eip155");
  const chainId = decimalChain(match.groups.ref);
  const registry = checksumAddress(match.groups.account);
  return { chainId, registry, caip10: `eip155:${chainId}:${registry}` };
}

function parseServiceEntry(value: unknown, index: number): ParsedService {
  if (!isPlainObject(value)) throw new Error(`services[${index}] is not an object`);
  if (typeof value.name !== "string" || value.name.trim().length === 0) {
    throw new Error(`services[${index}].name is missing`);
  }
  if (typeof value.endpoint !== "string" || value.endpoint.trim().length === 0) {
    throw new Error(`services[${index}].endpoint is missing`);
  }
  let version: string | null = null;
  if (value.version !== undefined) {
    if (typeof value.version !== "string" || value.version.trim().length === 0) {
      throw new Error(`services[${index}].version is not a non-empty string`);
    }
    version = value.version.trim();
  }
  return { name: value.name.trim(), endpoint: value.endpoint.trim(), version };
}

function serviceListsEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Fail closed. Malformed entries are not skipped. `endpoints` is accepted
 * only as the legacy alias when `services` is absent or deeply identical.
 */
export function validateRegistration(document: unknown, pointer: AgentPointer): ParsedRegistration {
  if (!isPlainObject(document)) throw new Error("registration file is not a JSON object");
  if (document.type !== REGISTRATION_TYPE) {
    throw new Error(`registration type is not ${REGISTRATION_TYPE}`);
  }
  const hasServices = Object.prototype.hasOwnProperty.call(document, "services");
  const hasEndpoints = Object.prototype.hasOwnProperty.call(document, "endpoints");
  let serviceSource: unknown;
  let legacyEndpointsField = false;
  if (hasServices && hasEndpoints) {
    if (!serviceListsEqual(document.services, document.endpoints)) {
      throw new Error("services and legacy endpoints disagree");
    }
    serviceSource = document.services;
    legacyEndpointsField = true;
  } else if (hasServices) {
    serviceSource = document.services;
  } else if (hasEndpoints) {
    serviceSource = document.endpoints;
    legacyEndpointsField = true;
  } else {
    throw new Error("registration file has neither services nor legacy endpoints");
  }
  if (!Array.isArray(serviceSource)) throw new Error("services is not an array");
  const services = serviceSource.map((entry, index) => parseServiceEntry(entry, index));

  let supportedTrust: string[] | null = null;
  if (Object.prototype.hasOwnProperty.call(document, "supportedTrust")) {
    if (!Array.isArray(document.supportedTrust)) throw new Error("supportedTrust is not an array");
    supportedTrust = document.supportedTrust.map((entry, index) => {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        throw new Error(`supportedTrust[${index}] is not a non-empty string`);
      }
      return entry.trim();
    });
  }

  if (!Array.isArray(document.registrations)) throw new Error("registrations is not an array");
  if (document.registrations.length === 0) throw new Error("registrations is empty");
  const registrations = document.registrations.map((entry, index) => {
    if (!isPlainObject(entry)) throw new Error(`registrations[${index}] is not an object`);
    if (typeof entry.agentRegistry !== "string") {
      throw new Error(`registrations[${index}].agentRegistry is not a string`);
    }
    let normalized;
    try {
      normalized = normalizeAgentRegistry(entry.agentRegistry);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`registrations[${index}].agentRegistry: ${detail}`);
    }
    let agentId: string;
    try {
      agentId = parseAgentId(entry.agentId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`registrations[${index}].agentId: ${detail}`);
    }
    return { agentRegistry: normalized.caip10, agentId };
  });

  const seen = new Map<string, string>();
  for (const entry of registrations) {
    const previous = seen.get(entry.agentRegistry);
    if (previous !== undefined && previous !== entry.agentId) {
      throw new Error(`registrations lists two agentIds for ${entry.agentRegistry}`);
    }
    seen.set(entry.agentRegistry, entry.agentId);
  }
  const bound = registrations.some(
    (entry) => entry.agentRegistry === pointer.agentRegistry && entry.agentId === pointer.agentId,
  );
  if (!bound) {
    throw new Error("registrations[] does not contain this agentRegistry and agentId");
  }

  const name = document.name;
  if (name !== undefined && (typeof name !== "string" || name.trim().length === 0)) {
    throw new Error("registration name is not a non-empty string");
  }
  return {
    name: typeof name === "string" ? name.trim() : null,
    services,
    supportedTrust,
    registrations,
    legacyEndpointsField,
  };
}

const MAX_REGISTRATION_BYTES = 512_000;

export interface RegistrationFetchOptions {
  /** Replaces only the HTTP exchange after URL, DNS, and IP policy. Tests only. */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Hostname lookup for the pinned client. Omitted uses one abortable resolver per hop. */
  dnsLookup?: SafeFetchOptions["dnsLookup"];
  connect?: SafeFetchOptions["connect"];
  ca?: SafeFetchOptions["ca"];
}

/**
 * Registration bodies must parse as JSON. IPFS gateways and static hosts often label
 * JSON as text/plain or application/octet-stream, so those are accepted too. HTML and
 * other types are rejected before the body is read.
 */
function registrationMediaType(value: string | null): boolean {
  if (isJsonMediaType(value)) return true;
  const mediaType = (value ?? "").split(";", 1)[0].trim().toLowerCase();
  return mediaType === "text/plain" || mediaType === "application/octet-stream";
}

/** Maps pinned-client errors to registration codes. No addresses, hosts, or stack text. */
function registrationTransportError(error: unknown): Error {
  const message = error instanceof Error ? error.message : "";
  if (/^manifest_[a-z_]+$/.test(message)) return new Error(message.replace(/^manifest_/, "registration_"));
  return new Error("registration_transport_failed");
}

/**
 * Retrieves an ERC-8004 registration document. `tokenURI` is untrusted.
 * data: URIs are parsed locally. ipfs:// maps to a fixed public HTTPS gateway.
 * Every network fetch goes through the pinned HTTPS client used for proof manifests:
 * HTTPS only, no userinfo, private and special-use addresses rejected, one validated
 * address per hop, original hostname for SNI, certificate and Host, redirects capped
 * and each hop revalidated, body size capped, abort and per-hop timeout applied.
 */
export async function fetchRegistrationDocument(
  uri: string,
  options: RegistrationFetchOptions = {},
): Promise<unknown> {
  const trimmed = uri.trim();
  if (trimmed.startsWith("data:")) return parseDataUri(trimmed);
  let url: string;
  if (trimmed.startsWith("ipfs://")) {
    url = ipfsToGateway(trimmed);
  } else if (trimmed.startsWith("https://")) {
    url = trimmed;
  } else {
    throw new Error("agentURI scheme is not https, ipfs, or data:application/json");
  }
  let result: Awaited<ReturnType<typeof safeFetchJsonBytes>>;
  try {
    result = await safeFetchJsonBytes(url, options.fetchImpl, {
      maxBytes: MAX_REGISTRATION_BYTES,
      timeoutMs: 12_000,
      signal: options.signal,
      dnsLookup: options.dnsLookup,
      connect: options.connect,
      ca: options.ca,
      acceptMediaType: registrationMediaType,
    });
  } catch (error) {
    throw registrationTransportError(error);
  }
  if (!result.response.ok) throw new Error(`registration fetch HTTP ${result.response.status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.bytes));
  } catch {
    throw new Error("registration body is not JSON");
  }
  return parsed;
}

function parseDataUri(uri: string): unknown {
  const match = /^data:application\/json(?:;charset=utf-8)?(?<base64>;base64)?,(?<data>.*)$/i.exec(uri);
  if (!match?.groups) throw new Error("data URI is not application/json");
  const payload = match.groups.base64
    ? Buffer.from(match.groups.data, "base64").toString("utf8")
    : decodeURIComponent(match.groups.data);
  if (Buffer.byteLength(payload) > MAX_REGISTRATION_BYTES) throw new Error("registration file exceeds size limit");
  try {
    return JSON.parse(payload);
  } catch {
    throw new Error("data URI payload is not JSON");
  }
}

function ipfsToGateway(uri: string): string {
  const rest = uri.slice("ipfs://".length).replace(/^ipfs\//, "");
  const slash = rest.indexOf("/");
  const cid = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "" : rest.slice(slash);
  if (!/^[A-Za-z0-9]+$/.test(cid)) throw new Error("ipfs CID is not a single path segment");
  return `https://ipfs.io/ipfs/${cid}${path}`;
}

export async function readIdentityOnChain(
  pointer: AgentPointer,
  options: {
    polygonRpcUrl?: string | null;
    rpcUrls?: Record<string, string>;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    dnsLookup?: SafeFetchOptions["dnsLookup"];
  } = {},
): Promise<ChainIdentityRead> {
  const notes: string[] = [];
  const rpcUrl = rpcUrlForChain(pointer.chainId, options);
  if (!rpcUrl) {
    return {
      agentUri: null,
      nftOwner: null,
      agentWallet: null,
      registration: null,
      notes,
      error: `No RPC configured for eip155:${pointer.chainId}`,
    };
  }
  const rpcLabel =
    options.rpcUrls?.[pointer.chainId] || (pointer.chainId === "137" && options.polygonRpcUrl)
      ? "env"
      : `public:${rpcUrl}`;
  notes.push(`Identity registry read via ${rpcLabel} on eip155:${pointer.chainId}.`);
  if (options.signal?.aborted) throw new Error("verification budget exceeded");
  const { provider, stop } = openJsonRpcProvider(rpcUrl, Number(pointer.chainId), options.signal);
  try {
    const code = await provider.getCode(pointer.registry);
    if (!code || code === "0x") {
      return {
        agentUri: null,
        nftOwner: null,
        agentWallet: null,
        registration: null,
        notes,
        error: `No contract code at ${pointer.registry} on eip155:${pointer.chainId}`,
      };
    }
    const tokenId = BigInt(pointer.agentId);
    let nftOwner: string;
    try {
      const raw = await provider.call({
        to: pointer.registry,
        data: identityInterface.encodeFunctionData("ownerOf", [tokenId]),
      });
      nftOwner = getAddress(identityInterface.decodeFunctionResult("ownerOf", raw)[0] as string);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const detail = scrubRpc(error instanceof Error ? error.message : String(error), rpcUrl);
      return {
        agentUri: null,
        nftOwner: null,
        agentWallet: null,
        registration: null,
        notes,
        error: `ownerOf reverted or returned a non-address (${detail})`,
      };
    }
    if (nftOwner === ZERO_ADDRESS) {
      return {
        agentUri: null,
        nftOwner: null,
        agentWallet: null,
        registration: null,
        notes,
        error: "ownerOf returned the zero address",
      };
    }
    let agentUri: string;
    try {
      const raw = await provider.call({
        to: pointer.registry,
        data: identityInterface.encodeFunctionData("tokenURI", [tokenId]),
      });
      agentUri = String(identityInterface.decodeFunctionResult("tokenURI", raw)[0]);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const detail = scrubRpc(error instanceof Error ? error.message : String(error), rpcUrl);
      return {
        agentUri: null,
        nftOwner,
        agentWallet: null,
        registration: null,
        notes,
        error: `tokenURI reverted (${detail})`,
      };
    }
    let agentWallet: string | null = null;
    try {
      const raw = await provider.call({
        to: pointer.registry,
        data: identityInterface.encodeFunctionData("getAgentWallet", [tokenId]),
      });
      const decoded = getAddress(identityInterface.decodeFunctionResult("getAgentWallet", raw)[0] as string);
      agentWallet = decoded === ZERO_ADDRESS ? null : decoded;
      if (!agentWallet) notes.push("getAgentWallet returned the zero address.");
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const detail = scrubRpc(error instanceof Error ? error.message : String(error), rpcUrl);
      notes.push(`getAgentWallet failed (${detail}). agent_wallet left unavailable.`);
    }
    if (agentUri.trim().length === 0) {
      return {
        agentUri: null,
        nftOwner,
        agentWallet,
        registration: null,
        notes,
        error: "tokenURI is empty",
      };
    }
    let registration: unknown;
    try {
      if (options.signal?.aborted) throw new Error("verification budget exceeded");
      registration = await fetchRegistrationDocument(agentUri, {
        fetchImpl: options.fetchImpl,
        signal: options.signal,
        dnsLookup: options.dnsLookup,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      return {
        agentUri,
        nftOwner,
        agentWallet,
        registration: null,
        notes,
        error: `registration fetch failed (${detail})`,
      };
    }
    return { agentUri, nftOwner, agentWallet, registration, notes, error: null };
  } finally {
    stop();
  }
}

export function ownersChecksumEqual(unsOwner: string | null, nftOwner: string | null): boolean | null {
  if (!unsOwner || !nftOwner) return null;
  try {
    return getAddress(unsOwner) === getAddress(nftOwner);
  } catch {
    return null;
  }
}

function absentIdentity(): IdentityResolution {
  return {
    standard: "none",
    status: "unavailable",
    pointer: null,
    pointerKeys: [],
    agentUri: null,
    nftOwner: null,
    agentWallet: null,
    agentWalletNotes: [],
    registration: null,
    supportedTrust: null,
    bindingStatus: "unavailable",
    ownersChecksumEqual: null,
    notes: ["No agent.erc8004 pointer on this name. Binding is not applicable."],
  };
}

function failedIdentity(
  status: "conflict" | "unverified",
  bindingStatus: BindingStatus,
  notes: string[],
  pointer: AgentPointer | null,
  extra: Partial<IdentityResolution> = {},
): IdentityResolution {
  return {
    standard: pointer ? "ERC-8004" : "unknown",
    status,
    pointer,
    pointerKeys: pointer?.sourceKeys ?? extra.pointerKeys ?? [],
    agentUri: extra.agentUri ?? null,
    nftOwner: extra.nftOwner ?? null,
    agentWallet: extra.agentWallet ?? null,
    agentWalletNotes: extra.agentWalletNotes ?? [],
    registration: null,
    supportedTrust: null,
    bindingStatus,
    ownersChecksumEqual: extra.ownersChecksumEqual ?? null,
    notes,
  };
}

/**
 * Apply the Phase 2A rule. Registration services from a rejected file are dropped.
 */
export function resolveIdentityFromReads(
  unsOwner: string | null,
  parsed: PointerParseResult,
  chain: ChainIdentityRead | null,
): IdentityResolution {
  if (!parsed.ok && parsed.reason === "absent") return absentIdentity();
  if (!parsed.ok) {
    return failedIdentity("conflict", "conflict", [
      `Identity pointer ${parsed.reason}: ${parsed.detail}`,
      "Fail closed. No registry was queried from a malformed or contradictory pointer.",
    ], null, { pointerKeys: parsed.sourceKeys });
  }
  const pointer = parsed.pointer;
  const notes = [...pointer.notes];
  if (!chain) {
    return failedIdentity("conflict", "conflict", [...notes, "Identity chain read is missing."], pointer);
  }
  notes.push(...chain.notes);
  if (chain.error) {
    return failedIdentity("conflict", "conflict", [...notes, chain.error, "Registration was not accepted."], pointer, {
      agentUri: chain.agentUri,
      nftOwner: chain.nftOwner,
      agentWallet: chain.agentWallet,
      agentWalletNotes: chain.notes.filter((note) => note.includes("getAgentWallet")),
    });
  }
  let registration: ParsedRegistration;
  try {
    registration = validateRegistration(chain.registration, pointer);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return failedIdentity(
      "conflict",
      "conflict",
      [...notes, `Registration binding failed: ${detail}`, "Services from this file were not applied."],
      pointer,
      {
        agentUri: chain.agentUri,
        nftOwner: chain.nftOwner,
        agentWallet: chain.agentWallet,
      },
    );
  }
  if (registration.legacyEndpointsField) {
    notes.push("Registration used the legacy endpoints field. services is preferred.");
  }
  const equal = ownersChecksumEqual(unsOwner, chain.nftOwner);
  if (equal === null) {
    return failedIdentity(
      "conflict",
      "conflict",
      [...notes, "UNS owner and Identity ownerOf could not both be checksummed. Not marked verified."],
      pointer,
      { agentUri: chain.agentUri, nftOwner: chain.nftOwner, agentWallet: chain.agentWallet, ownersChecksumEqual: null },
    );
  }
  if (!equal) {
    notes.push("Pointer declared. UNS owner and Identity NFT owner are not checksum-equal. Binding unverified.");
    notes.push("Same-address match was not met. This is not a trust failure and it is not a verification.");
    return {
      standard: "ERC-8004",
      status: "unverified",
      pointer,
      pointerKeys: pointer.sourceKeys,
      agentUri: chain.agentUri,
      nftOwner: chain.nftOwner,
      agentWallet: chain.agentWallet,
      agentWalletNotes: chain.agentWallet ? ["On-chain getAgentWallet. Not a Unstoppable payment record."] : [],
      registration,
      supportedTrust: registration.supportedTrust,
      bindingStatus: "unverified",
      ownersChecksumEqual: false,
      notes,
    };
  }
  notes.push("UNS owner and Identity NFT owner are checksum-equal. Phase 2A demo binding verified.");
  notes.push("Same-address match establishes control binding for this demo only. It is not sufficient for trust.");
  return {
    standard: "ERC-8004",
    status: "verified",
    pointer,
    pointerKeys: pointer.sourceKeys,
    agentUri: chain.agentUri,
    nftOwner: chain.nftOwner,
    agentWallet: chain.agentWallet,
    agentWalletNotes: chain.agentWallet
      ? ["On-chain getAgentWallet. Payment records stay on Unstoppable. This wallet is not spending authority."]
      : ["getAgentWallet is unset."],
    registration,
    supportedTrust: registration.supportedTrust,
    bindingStatus: "verified",
    ownersChecksumEqual: true,
    notes,
  };
}
