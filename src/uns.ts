/**
 * Unstoppable `.ai4` reads.
 * Polygon UNS via ProxyReader getData. No record writes.
 * Resolution HTTP API is used only when UD_API_KEY is supplied by the caller.
 */

import { Interface, getAddress, namehash } from "ethers";
import { openJsonRpcProvider } from "./rpc-transport.js";
import { safeFetchJsonBytes, type SafeFetchOptions } from "./safe-fetch.js";
import type { UnsResolution } from "./types.js";

export const POLYGON_CHAIN_REF = "137";
export const UNS_REGISTRY = "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f";
export const PROXY_READER = "0x91EDd8708062bd4233f4Dd0FCE15A7cb4d500091";

/**
 * Public defaults. A caller-supplied POLYGON_RPC_URL replaces this list entirely.
 * polygon-rpc.com answered HTTP 401 ("API key disabled") on 2026-09-28, so the
 * working public endpoint is tried first. The 401 endpoint stays as a fallback.
 */
export const PUBLIC_POLYGON_RPCS = [
  "https://polygon-bor-rpc.publicnode.com",
  "https://polygon-rpc.com",
] as const;

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Keys read on chain. UNS getData does not enumerate unknown keys.
 * Payment and agent keys outside this list are still parsed when a
 * Resolution API or fixture record map includes them.
 */
export const PROBE_KEYS = [
  "ipfs.html.value",
  "dweb.ipfs.hash",
  "browser.redirect_url",
  "crypto.ETH.address",
  "crypto.SOL.address",
  "crypto.BTC.address",
  "crypto.ETH.version.ERC20.address",
  "crypto.USDT.version.ERC20.address",
  "token.EVM.address",
  "token.EVM.ETH.address",
  "token.SOL.address",
  "agent.erc8004",
  "agent.erc8004.registry",
  "agent.erc8004.id",
  "agentRegistry",
  "agentId",
  "agent.endpoint.mcp",
  "agent.endpoint.a2a",
  "agent.endpoint.web",
  "agent.endpoint.proof",
  "ai4.proof",
  "ai4.proof.sha256",
  "agent.endpoint.authority",
  "agent-endpoint[mcp]",
  "agent-endpoint[a2a]",
  "agent-endpoint[web]",
  "agent-endpoint[proof]",
  "agent-endpoint[authority]",
] as const;

const PROXY_READER_ABI = [
  "function getData(string[] keys, uint256 tokenId) view returns (address resolver, address owner, string[] values)",
  "function getMany(string[] keys, uint256 tokenId) view returns (string[] values)",
];

const proxyReaderInterface = new Interface(PROXY_READER_ABI);

export class UnsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsError";
  }
}

/** Second-level `.ai4` only. DNS case is folded; record values are not. */
export function normalizeAi4Name(input: string): string {
  const name = input.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai4$/.test(name)) {
    throw new UnsError(`Not a second-level .ai4 name: ${input}`);
  }
  return name;
}

export function unsNamehash(name: string): { hex: string; decimal: string } {
  const hex = namehash(name).toLowerCase();
  return { hex, decimal: BigInt(hex).toString(10) };
}

export function emptyRecords(keys: readonly string[], values: readonly string[]): Record<string, string> {
  if (keys.length !== values.length) {
    throw new UnsError(`getData returned ${values.length} values for ${keys.length} keys`);
  }
  const records: Record<string, string> = {};
  const ordered = [...keys].map((key, index) => [key, values[index] ?? ""] as const);
  ordered.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [key, value] of ordered) {
    const trimmed = value.trim();
    if (trimmed.length > 0) records[key] = trimmed;
  }
  return records;
}

export function checksumOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const checksum = getAddress(value);
    if (checksum === ZERO_ADDRESS) return null;
    return checksum;
  } catch {
    return null;
  }
}

export function parseGetDataResult(
  name: string,
  keys: readonly string[],
  resolver: string,
  owner: string,
  values: readonly string[],
  rpcSource: string,
): UnsResolution {
  const { hex, decimal } = unsNamehash(name);
  const records = emptyRecords(keys, values);
  const ownerChecksum = checksumOrNull(owner);
  const resolverChecksum = checksumOrNull(resolver);
  const found = ownerChecksum !== null;
  return {
    name,
    tokenId: found ? decimal : null,
    namehash: hex,
    owner: ownerChecksum,
    resolver: resolverChecksum,
    records,
    source: "proxy_reader",
    rpcSource,
    found,
    notes: found
      ? [
          "Records are the probed key set returned by ProxyReader getData. Unset keys are omitted. This is not a full on-chain key enumeration.",
        ]
      : ["ProxyReader owner is the zero address. The name is not registered."],
  };
}

function rpcSourceLabel(url: string, fromEnv: boolean): string {
  if (fromEnv) return "env:POLYGON_RPC_URL";
  return `public:${url}`;
}

async function getDataAt(
  rpcUrl: string,
  tokenId: bigint,
  keys: readonly string[],
  signal?: AbortSignal,
): Promise<{ resolver: string; owner: string; values: string[] }> {
  if (signal?.aborted) throw new UnsError("verification budget exceeded");
  const { provider, stop } = openJsonRpcProvider(rpcUrl, 137, signal);
  try {
    const data = proxyReaderInterface.encodeFunctionData("getData", [keys, tokenId]);
    const raw = await provider.call({ to: PROXY_READER, data });
    const decoded = proxyReaderInterface.decodeFunctionResult("getData", raw);
    const resolver = String(decoded[0]);
    const owner = String(decoded[1]);
    const values = (decoded[2] as string[]).map((value) => String(value));
    return { resolver, owner, values };
  } finally {
    stop();
  }
}

export async function readUnsOnChain(
  name: string,
  options: { rpcUrl?: string | null; signal?: AbortSignal } = {},
): Promise<UnsResolution> {
  const normalized = normalizeAi4Name(name);
  const { decimal } = unsNamehash(normalized);
  const tokenId = BigInt(decimal);
  const fromEnv = Boolean(options.rpcUrl);
  const urls = fromEnv && options.rpcUrl ? [options.rpcUrl] : [...PUBLIC_POLYGON_RPCS];
  const errors: string[] = [];
  for (const url of urls) {
    if (options.signal?.aborted) throw new UnsError("verification budget exceeded");
    try {
      const result = await getDataAt(url, tokenId, PROBE_KEYS, options.signal);
      return parseGetDataResult(
        normalized,
        PROBE_KEYS,
        result.resolver,
        result.owner,
        result.values,
        rpcSourceLabel(url, fromEnv),
      );
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const redacted = fromEnv ? message.split(url).join("POLYGON_RPC_URL") : message;
      errors.push(`${fromEnv ? "POLYGON_RPC_URL" : url}: ${redacted.slice(0, 300)}`);
    }
  }
  throw new UnsError(`Polygon ProxyReader getData failed. ${errors.join(" | ")}`);
}

interface ResolutionApiBody {
  meta?: {
    owner?: unknown;
    resolver?: unknown;
    networkId?: unknown;
    type?: unknown;
    tokenId?: unknown;
    namehash?: unknown;
    domain?: unknown;
  };
  records?: unknown;
}

export function parseResolutionApiBody(name: string, body: unknown): UnsResolution {
  if (!body || typeof body !== "object") {
    throw new UnsError("Resolution API body is not an object");
  }
  const typed = body as ResolutionApiBody;
  const meta = typed.meta ?? {};
  if (meta.networkId !== undefined && meta.networkId !== 137 && meta.networkId !== "137") {
    throw new UnsError(`Resolution API reported networkId ${String(meta.networkId)}, expected 137`);
  }
  if (meta.type !== undefined && meta.type !== "Uns" && meta.type !== "UNS") {
    throw new UnsError(`Resolution API reported type ${String(meta.type)}, expected UNS`);
  }
  const records = recordMap(typed.records);
  const { hex, decimal } = unsNamehash(name);
  if (typeof meta.namehash === "string" && meta.namehash.toLowerCase() !== hex) {
    throw new UnsError("Resolution API namehash does not match EIP-137 namehash");
  }
  if (typeof meta.tokenId === "string" && meta.tokenId !== decimal) {
    throw new UnsError("Resolution API tokenId does not match namehash");
  }
  const owner = checksumOrNull(typeof meta.owner === "string" ? meta.owner : null);
  return {
    name,
    tokenId: owner ? decimal : null,
    namehash: hex,
    owner,
    resolver: checksumOrNull(typeof meta.resolver === "string" ? meta.resolver : null),
    records,
    source: "resolution_api",
    rpcSource: null,
    found: owner !== null,
    notes: [
      "Resolved via Unstoppable Resolution API. Record map is whatever the API returned; empty values are omitted.",
    ],
  };
}

export function parseProfileApiBody(name: string, body: unknown): UnsResolution {
  if (!body || typeof body !== "object") {
    throw new UnsError("Profile API body is not an object");
  }
  const typed = body as {
    metadata?: {
      owner?: unknown;
      resolver?: unknown;
      networkId?: unknown;
      type?: unknown;
      tokenId?: unknown;
      namehash?: unknown;
    };
    records?: unknown;
    cryptoVerifications?: unknown;
  };
  const meta = typed.metadata ?? {};
  if (meta.networkId !== undefined && meta.networkId !== 137 && meta.networkId !== "137") {
    throw new UnsError(`Profile API reported networkId ${String(meta.networkId)}, expected 137`);
  }
  if (meta.type !== undefined && meta.type !== "Uns" && meta.type !== "UNS") {
    throw new UnsError(`Profile API reported type ${String(meta.type)}, expected UNS`);
  }
  const { hex, decimal } = unsNamehash(name);
  if (typeof meta.namehash === "string" && meta.namehash.toLowerCase() !== hex) {
    throw new UnsError("Profile API namehash does not match EIP-137 namehash");
  }
  if (typeof meta.tokenId === "string" && meta.tokenId !== decimal) {
    throw new UnsError("Profile API tokenId does not match namehash");
  }
  const owner = checksumOrNull(typeof meta.owner === "string" ? meta.owner : null);
  return {
    name,
    tokenId: owner ? decimal : null,
    namehash: hex,
    owner,
    resolver: checksumOrNull(typeof meta.resolver === "string" ? meta.resolver : null),
    records: recordMap(typed.records),
    source: "profile_api",
    rpcSource: null,
    found: owner !== null,
    notes: [
      "Resolved via the public Profile API. The profile may omit records the owner has not published. cryptoVerifications are ownership attestations, not payment records, and are not copied into wallets.",
    ],
  };
}

function recordMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new UnsError("records is not an object");
  }
  const records: Record<string, string> = {};
  for (const key of Object.keys(value).sort()) {
    const raw = (value as Record<string, unknown>)[key];
    if (typeof raw !== "string") {
      throw new UnsError(`record ${key} is not a string`);
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) records[key] = trimmed;
  }
  return records;
}

/** The only origin the Unstoppable Resolution and Profile API reads may contact. */
export const UD_API_ORIGIN = "https://api.unstoppabledomains.com";
/** Exact body cap for Unstoppable API responses, measured after decompression: 1 MiB. */
export const MAX_UD_API_BYTES = 1_048_576;
export const UD_API_TIMEOUT_MS = 12_000;

/**
 * Transport options for Unstoppable API reads. Production passes none of these and
 * uses the pinned HTTPS client. fetchImpl is a test hook that replaces only the HTTP
 * exchange after the origin check and address pin; it never defaults to global fetch.
 */
export interface UdApiOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  dnsLookup?: SafeFetchOptions["dnsLookup"];
  connect?: SafeFetchOptions["connect"];
  ca?: SafeFetchOptions["ca"];
  /** Tests only. Production uses UD_API_TIMEOUT_MS. */
  timeoutMs?: number;
}

function udApiTransportError(error: unknown): UnsError {
  const code = error instanceof Error ? error.message : "";
  if (code === "manifest_redirect_limit" || code === "manifest_redirect_missing_location") {
    return new UnsError("Unstoppable API request failed (ud_api_redirect_rejected)");
  }
  if (/^manifest_[a-z_]+$/.test(code)) {
    return new UnsError(`Unstoppable API request failed (${code.replace(/^manifest_/, "ud_api_")})`);
  }
  return new UnsError("Unstoppable API request failed (ud_api_transport_failed)");
}

/**
 * Fixed-origin JSON GET against api.unstoppabledomains.com. HTTPS only, exact origin,
 * no redirects (any 3xx fails and Location is never contacted), JSON media type
 * required, body capped at MAX_UD_API_BYTES before parsing, 12 s timeout plus the
 * caller's verification signal. Uses the pinned client, so proxy env is ignored.
 * The authorization header, when given, is sent on this single request only.
 */
export async function fetchUdApiJson(
  path: string,
  options: UdApiOptions & { authorization?: string } = {},
): Promise<unknown> {
  if (!path.startsWith("/") || path.startsWith("//")) throw new UnsError("Unstoppable API path rejected");
  const url = new URL(path, UD_API_ORIGIN);
  if (url.origin !== UD_API_ORIGIN || url.username || url.password) {
    throw new UnsError("Unstoppable API path rejected");
  }
  const initialHeaders: Record<string, string> = { accept: "application/json" };
  if (options.authorization) initialHeaders.authorization = options.authorization;
  let result: Awaited<ReturnType<typeof safeFetchJsonBytes>>;
  try {
    result = await safeFetchJsonBytes(url.toString(), options.fetchImpl, {
      maxBytes: MAX_UD_API_BYTES,
      maxRedirects: 0,
      timeoutMs: options.timeoutMs ?? UD_API_TIMEOUT_MS,
      signal: options.signal,
      dnsLookup: options.dnsLookup,
      connect: options.connect,
      ca: options.ca,
      initialHeaders,
    });
  } catch (error) {
    throw udApiTransportError(error);
  }
  if (!result.response.ok) {
    throw new UnsError(`Unstoppable API ${url.pathname.split("/")[1]} returned HTTP ${result.response.status}`);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.bytes)) as unknown;
  } catch {
    throw new UnsError("Unstoppable API body is not JSON");
  }
}

export async function readUnsViaResolutionApi(
  name: string,
  apiKey: string,
  options: UdApiOptions = {},
): Promise<UnsResolution> {
  const normalized = normalizeAi4Name(name);
  const body = await fetchUdApiJson(`/resolve/domains/${encodeURIComponent(normalized)}`, {
    ...options,
    authorization: `Bearer ${apiKey}`,
  });
  return parseResolutionApiBody(normalized, body);
}

export async function readUnsViaProfileApi(name: string, options: UdApiOptions = {}): Promise<UnsResolution> {
  const normalized = normalizeAi4Name(name);
  const body = await fetchUdApiJson(`/profile/public/${encodeURIComponent(normalized)}`, options);
  return parseProfileApiBody(normalized, body);
}

/**
 * Prefer ProxyReader. On RPC failure, use the Resolution API when a key was
 * provided, then the public Profile API. Never embeds the API key in the result.
 */
export async function readUns(
  name: string,
  options: { rpcUrl?: string | null; udApiKey?: string | null } & UdApiOptions = {},
): Promise<UnsResolution> {
  const errors: string[] = [];
  try {
    return await readUnsOnChain(name, { rpcUrl: options.rpcUrl, signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const api: UdApiOptions = {
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    dnsLookup: options.dnsLookup,
    connect: options.connect,
    ca: options.ca,
    timeoutMs: options.timeoutMs,
  };
  if (options.udApiKey) {
    if (options.signal?.aborted) throw new UnsError("verification budget exceeded");
    try {
      const viaApi = await readUnsViaResolutionApi(name, options.udApiKey, api);
      viaApi.notes = [...viaApi.notes, `On-chain read failed first: ${errors.join(" | ")}`];
      return viaApi;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (options.signal?.aborted) throw new UnsError("verification budget exceeded");
  try {
    const viaProfile = await readUnsViaProfileApi(name, api);
    viaProfile.notes = [...viaProfile.notes, `On-chain read failed first: ${errors.join(" | ")}`];
    return viaProfile;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    errors.push(error instanceof Error ? error.message : String(error));
  }
  throw new UnsError(errors.join(" | "));
}
