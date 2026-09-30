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

function specialIpv4(value: string): boolean {
  const p = parseIpv4(value);
  if (!p) return true;
  const [a, b, c] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6Groups(value: string): number[] | null {
  let ip = value.toLowerCase().replace(/^\[|\]$/g, "");
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);

  const ipv4Tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (ipv4Tail) {
    const v4 = parseIpv4(ipv4Tail[2]);
    if (!v4) return null;
    const hi = (v4[0] << 8) | v4[1];
    const lo = (v4[2] << 8) | v4[3];
    ip = `${ipv4Tail[1]}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const parts = ip.split("::");
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  if (parts.length === 1 && left.length !== 8) return null;
  if (parts.length === 2 && left.length + right.length >= 8) return null;

  const parseSide = (items: string[]): number[] | null => {
    const out: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
      out.push(Number.parseInt(item, 16));
    }
    return out;
  };
  const l = parseSide(left);
  const r = parseSide(right);
  if (!l || !r) return null;
  const zeros = parts.length === 2 ? new Array(8 - l.length - r.length).fill(0) : [];
  const groups = [...l, ...zeros, ...r];
  return groups.length === 8 ? groups : null;
}

function mappedIpv4(groups: number[]): string | null {
  const firstFiveZero = groups.slice(0, 5).every((n) => n === 0);
  if (firstFiveZero && groups[5] === 0xffff) {
    return [
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ].join(".");
  }
  return null;
}

function specialIpv6(value: string): boolean {
  const groups = parseIpv6Groups(value);
  if (!groups) return true;

  const mapped = mappedIpv4(groups);
  if (mapped) return specialIpv4(mapped);

  const allZero = groups.every((n) => n === 0);
  const loopback = groups.slice(0, 7).every((n) => n === 0) && groups[7] === 1;
  if (allZero || loopback) return true;

  // Accept only global-unicast IPv6 (2000::/3), then exclude documentation space.
  if (groups[0] < 0x2000 || groups[0] > 0x3fff) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  return false;
}

export function isPrivateOrSpecialIp(value: string): boolean {
  const normalized = value.replace(/^\[|\]$/g, "");
  const version = isIP(normalized);
  if (version === 4) return specialIpv4(normalized);
  if (version === 6) return specialIpv6(normalized);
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
  if (lengthHeader && Number(lengthHeader) > maxBytes) {
    await response.body?.cancel();
    throw new Error("manifest_too_large");
  }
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

function isJsonMediaType(value: string | null): boolean {
  if (!value) return false;
  const mediaType = value.split(";", 1)[0].trim().toLowerCase();
  return mediaType === "application/json" || mediaType.endsWith("+json");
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
      await response.body?.cancel();
      if (redirects === maxRedirects) throw new Error("manifest_redirect_limit");
      const location = response.headers.get("location");
      if (!location) throw new Error("manifest_redirect_missing_location");
      const next = new URL(location, current).toString();
      current = (await assertPublicHttpsUrl(next, options.dnsLookup)).toString();
      continue;
    }

    if (response.ok && !isJsonMediaType(response.headers.get("content-type"))) {
      await response.body?.cancel();
      throw new Error("manifest_content_type_rejected");
    }
    const bytes = response.ok ? await readLimited(response, maxBytes) : new Uint8Array();
    return { response, bytes, finalUrl: current };
  }
  throw new Error("manifest_redirect_limit");
}
