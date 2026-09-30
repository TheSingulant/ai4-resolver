import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const DEFAULT_MAX_MANIFEST_BYTES = 256 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;

function parseIpv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function privateIpv4(value: string): boolean {
  const p = parseIpv4(value);
  if (!p) return false;
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function privateIpv6(value: string): boolean {
  const ip = value.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(ip)) return true;
  if (ip.startsWith("2001:db8:")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  return mapped ? privateIpv4(mapped[1]) : false;
}

export function isPrivateOrSpecialIp(value: string): boolean {
  const version = isIP(value.replace(/^\[|\]$/g, ""));
  if (version === 4) return privateIpv4(value);
  if (version === 6) return privateIpv6(value);
  return true;
}

export async function assertPublicHttpsUrl(
  rawUrl: string,
  dnsLookup: typeof lookup = lookup,
): Promise<URL> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("manifest_url_rejected");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("manifest_host_rejected");
  }
  if (isIP(hostname)) {
    if (isPrivateOrSpecialIp(hostname)) throw new Error("manifest_host_rejected");
    return url;
  }
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some((entry) => isPrivateOrSpecialIp(entry.address))) {
    throw new Error("manifest_host_rejected");
  }
  return url;
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > maxBytes) throw new Error("manifest_too_large");
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("manifest_too_large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface SafeFetchResult {
  response: Response;
  bytes: Uint8Array;
  finalUrl: string;
}

export async function safeFetchJsonBytes(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
  options: {
    maxBytes?: number;
    maxRedirects?: number;
    dnsLookup?: typeof lookup;
  } = {},
): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let current = (await assertPublicHttpsUrl(rawUrl, options.dnsLookup)).toString();

  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const response = await fetchImpl(current, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === maxRedirects) throw new Error("manifest_redirect_limit");
      const location = response.headers.get("location");
      if (!location) throw new Error("manifest_redirect_missing_location");
      const next = new URL(location, current).toString();
      current = (await assertPublicHttpsUrl(next, options.dnsLookup)).toString();
      continue;
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (response.ok && !contentType.includes("application/json") && !contentType.includes("+json")) {
      throw new Error("manifest_content_type_rejected");
    }
    const bytes = response.ok ? await readLimited(response, maxBytes) : new Uint8Array();
    return { response, bytes, finalUrl: current };
  }
  throw new Error("manifest_redirect_limit");
}
