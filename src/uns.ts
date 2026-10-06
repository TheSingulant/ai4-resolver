/**
 * Unstoppable `.ai4` reads.
 * Polygon UNS via ProxyReader getData. No record writes.
 * Resolution HTTP API is used only when UD_API_KEY is supplied by the caller.
 */

import { FetchRequest, Interface, JsonRpcProvider, getAddress, namehash } from "ethers";
import { attemptSignal } from "./deadline.js";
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
  const request = new FetchRequest(rpcUrl);
  request.timeout = 12_000;
  const provider = new JsonRpcProvider(request, 137, { staticNetwork: true });
  const onAbort = () => {
    request.cancel();
    provider.destroy();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const data = proxyReaderInterface.encodeFunctionData("getData", [keys, tokenId]);
    const raw = await provider.call({ to: PROXY_READER, data });
    const decoded = proxyReaderInterface.decodeFunctionResult("getData", raw);
    const resolver = String(decoded[0]);
    const owner = String(decoded[1]);
    const values = (decoded[2] as string[]).map((value) => String(value));
    return { resolver, owner, values };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    provider.destroy();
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

async function readJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetchImpl(url, { ...init, signal: attemptSignal(12_000, signal) });
  if (!response.ok) {
    throw new UnsError(`${url} returned HTTP ${response.status}`);
  }
  return response.json() as Promise<unknown>;
}

export async function readUnsViaResolutionApi(
  name: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<UnsResolution> {
  const normalized = normalizeAi4Name(name);
  const body = await readJson(
    `https://api.unstoppabledomains.com/resolve/domains/${encodeURIComponent(normalized)}`,
    { headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" } },
    fetchImpl,
    signal,
  );
  return parseResolutionApiBody(normalized, body);
}

export async function readUnsViaProfileApi(
  name: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<UnsResolution> {
  const normalized = normalizeAi4Name(name);
  const body = await readJson(
    `https://api.unstoppabledomains.com/profile/public/${encodeURIComponent(normalized)}`,
    { headers: { accept: "application/json" } },
    fetchImpl,
    signal,
  );
  return parseProfileApiBody(normalized, body);
}

/**
 * Prefer ProxyReader. On RPC failure, use the Resolution API when a key was
 * provided, then the public Profile API. Never embeds the API key in the result.
 */
export async function readUns(
  name: string,
  options: { rpcUrl?: string | null; udApiKey?: string | null; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<UnsResolution> {
  const errors: string[] = [];
  try {
    return await readUnsOnChain(name, { rpcUrl: options.rpcUrl, signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  if (options.udApiKey) {
    if (options.signal?.aborted) throw new UnsError("verification budget exceeded");
    try {
      const viaApi = await readUnsViaResolutionApi(name, options.udApiKey, fetchImpl, options.signal);
      viaApi.notes = [...viaApi.notes, `On-chain read failed first: ${errors.join(" | ")}`];
      return viaApi;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (options.signal?.aborted) throw new UnsError("verification budget exceeded");
  try {
    const viaProfile = await readUnsViaProfileApi(name, fetchImpl, options.signal);
    viaProfile.notes = [...viaProfile.notes, `On-chain read failed first: ${errors.join(" | ")}`];
    return viaProfile;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    errors.push(error instanceof Error ? error.message : String(error));
  }
  throw new UnsError(errors.join(" | "));
}
