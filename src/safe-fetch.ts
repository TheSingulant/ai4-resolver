import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import tls from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { attemptSignal } from "./deadline.js";
import { lookupManifestHost } from "./manifest-dns.js";

export const DEFAULT_MAX_MANIFEST_BYTES = 256 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

export interface PinEvent {
  hop: number;
  hostname: string;
  address: string;
  family: 4 | 6;
}

export type PinnedSocketOptions = tls.ConnectionOptions & { family?: number };

export type PinnedTlsConnect = (options: PinnedSocketOptions) => tls.TLSSocket;

export interface SafeFetchOptions {
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  /** Stops the attempt early. The per-hop timeout still applies. Address selection is unchanged. */
  signal?: AbortSignal;
  dnsLookup?: typeof lookup;
  connect?: PinnedTlsConnect;
  ca?: tls.ConnectionOptions["ca"];
  onPin?: (event: PinEvent) => void;
  /** Media types accepted on a 2xx body. Defaults to JSON (`application/json` or `+json`). */
  acceptMediaType?: (contentType: string | null) => boolean;
  /**
   * Extra request headers for the first hop only. Never sent on a redirect hop, so a
   * credential cannot follow a Location to another origin. Host is always derived.
   */
  initialHeaders?: Record<string, string>;
}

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

function bareHostname(url: URL): string {
  let hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  while (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
  return hostname;
}

function hostHeader(url: URL, hostname: string): string {
  const formatted = hostname.includes(":") ? `[${hostname}]` : hostname;
  if (!url.port || url.port === "443") return formatted;
  return `${formatted}:${url.port}`;
}

function parseHttpsUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("manifest_url_rejected");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("manifest_url_rejected");
  }
  const hostname = bareHostname(url);
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("manifest_host_rejected");
  }
  return url;
}

interface PinnedTarget {
  url: URL;
  hostname: string;
  address: string;
  family: 4 | 6;
  port: number;
  hostHeader: string;
  path: string;
  servername?: string;
}

async function pinHttpsUrl(rawUrl: string, dnsLookup: typeof lookup): Promise<PinnedTarget> {
  const url = parseHttpsUrl(rawUrl);
  const hostname = bareHostname(url);
  const selected = await selectValidatedAddress(hostname, dnsLookup);
  const servername = isIP(hostname) ? undefined : hostname;
  return {
    url,
    hostname,
    address: selected.address,
    family: selected.family,
    port: url.port ? Number(url.port) : 443,
    hostHeader: hostHeader(url, hostname),
    path: `${url.pathname}${url.search}`,
    servername,
  };
}

async function selectValidatedAddress(
  hostname: string,
  dnsLookup: typeof lookup,
): Promise<{ address: string; family: 4 | 6 }> {
  if (isIP(hostname)) {
    if (isPrivateOrSpecialIp(hostname)) throw new Error("manifest_host_rejected");
    return { address: hostname, family: isIP(hostname) as 4 | 6 };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    if (error instanceof Error && error.message === "manifest_timeout") throw error;
    throw new Error("manifest_host_rejected");
  }
  if (!Array.isArray(records)) throw new Error("manifest_host_rejected");

  for (const entry of records) {
    if (!entry || typeof entry.address !== "string") continue;
    const address = entry.address.replace(/^\[|\]$/g, "");
    const version = isIP(address);
    if (version !== 4 && version !== 6) continue;
    if (isPrivateOrSpecialIp(address)) continue;
    return { address, family: version };
  }
  throw new Error("manifest_host_rejected");
}

function defaultManifestLookup(signal?: AbortSignal): typeof lookup {
  return (async (hostname: string) => lookupManifestHost(hostname, signal)) as unknown as typeof lookup;
}

export async function assertPublicHttpsUrl(
  rawUrl: string,
  dnsLookup: typeof lookup = lookup,
): Promise<URL> {
  return (await pinHttpsUrl(rawUrl, dnsLookup)).url;
}

function tracePin(event: PinEvent, onPin?: (event: PinEvent) => void): void {
  onPin?.(event);
  if (process.env.AI4_FETCH_PIN_LOG === "1") {
    process.stderr.write(
      `ai4-fetch-pin hop=${event.hop} host=${event.hostname} address=${event.address} family=IPv${event.family}\n`,
    );
  }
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

export function isJsonMediaType(value: string | null): boolean {
  if (!value) return false;
  const mediaType = value.split(";", 1)[0].trim().toLowerCase();
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function toHeaders(headers: http.IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) out.append(key, item);
    } else {
      out.set(key, value);
    }
  }
  return out;
}

function decodeStream(stream: Readable, encoding: string | null): Readable {
  const value = (encoding ?? "identity").split(",")[0]?.trim().toLowerCase() ?? "identity";
  if (value === "identity" || value === "") return stream;
  if (value === "gzip" || value === "x-gzip") return stream.pipe(createGunzip());
  if (value === "deflate") return stream.pipe(createInflate());
  if (value === "br") return stream.pipe(createBrotliDecompress());
  stream.destroy();
  throw new Error("manifest_transport_failed");
}

async function readDecoded(
  stream: Readable,
  encoding: string | null,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (signal.aborted) throw new Error("manifest_timeout");
  const source = decodeStream(stream, encoding);
  const onAbort = () => {
    source.destroy(new Error("manifest_timeout"));
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of source) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) throw new Error("manifest_too_large");
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof Error && (error.message === "manifest_too_large" || error.message === "manifest_timeout")) {
      throw error;
    }
    if (signal.aborted) throw new Error("manifest_timeout");
    throw new Error("manifest_transport_failed");
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  return new Uint8Array(Buffer.concat(chunks, total));
}

interface Hop {
  status: number;
  headers: Headers;
  readBody: (maxBytes: number) => Promise<Uint8Array>;
  cancel: () => void;
}

function transportError(error: unknown, signal: AbortSignal): Error {
  const name = error instanceof Error ? error.name : "";
  if (signal.aborted || name === "AbortError" || name === "TimeoutError") {
    return new Error("manifest_timeout");
  }
  return new Error("manifest_transport_failed");
}

function pinnedHop(
  target: PinnedTarget,
  options: {
    connect: PinnedTlsConnect;
    ca?: tls.ConnectionOptions["ca"];
    signal: AbortSignal;
    timeoutMs: number;
    extraHeaders?: Record<string, string>;
  },
): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const agent = new https.Agent({ keepAlive: false, maxSockets: 1, maxFreeSockets: 0 });
    let socket: tls.TLSSocket | undefined;
    let request: http.ClientRequest | undefined;
    let settled = false;
    let destroyed = false;

    const destroyAll = () => {
      if (destroyed) return;
      destroyed = true;
      socket?.destroy();
      request?.destroy();
      agent.destroy();
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      destroyAll();
      reject(error);
    };

    agent.createConnection = ((opts: PinnedSocketOptions) => {
      const tlsOptions: PinnedSocketOptions = {
        host: opts.host,
        port: opts.port,
        family: opts.family,
        rejectUnauthorized: true,
      };
      if (typeof opts.servername === "string" && opts.servername.length > 0 && !isIP(opts.servername)) {
        tlsOptions.servername = opts.servername;
      }
      if (options.ca !== undefined) tlsOptions.ca = options.ca;
      socket = options.connect(tlsOptions);
      socket.once("error", (error: NodeJS.ErrnoException) => {
        fail(transportError(error, options.signal));
      });
      return socket;
    }) as https.Agent["createConnection"];

    const req = https.request(
      {
        method: "GET",
        agent,
        host: target.address,
        family: target.family,
        port: target.port,
        servername: target.servername,
        path: target.path || "/",
        headers: {
          ...withoutHost(options.extraHeaders),
          host: target.hostHeader,
          "user-agent": "ai4-resolver/0.1",
          accept: "application/json",
          "accept-encoding": "identity",
          connection: "close",
        },
        rejectUnauthorized: true,
        ca: options.ca,
        signal: options.signal,
      },
      (res) => {
        if (settled) {
          res.destroy();
          destroyAll();
          return;
        }
        settled = true;
        const headers = toHeaders(res.headers);
        let closed = false;
        const cancel = () => {
          if (closed) return;
          closed = true;
          res.destroy();
          destroyAll();
        };
        resolve({
          status: res.statusCode ?? 0,
          headers,
          cancel,
          readBody: async (maxBytes: number) => {
            try {
              const lengthHeader = headers.get("content-length");
              if (lengthHeader && Number(lengthHeader) > maxBytes) throw new Error("manifest_too_large");
              return await readDecoded(res, headers.get("content-encoding"), maxBytes, options.signal);
            } finally {
              cancel();
            }
          },
        });
      },
    );
    request = req;
    req.setTimeout(options.timeoutMs, () => {
      fail(new Error("manifest_timeout"));
    });
    req.on("error", (error) => {
      fail(transportError(error, options.signal));
    });
    if (options.signal.aborted) {
      fail(new Error("manifest_timeout"));
      return;
    }
    options.signal.addEventListener("abort", () => fail(new Error("manifest_timeout")), { once: true });
    req.end();
  });
}

function withoutHost(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() !== "host") out[key.toLowerCase()] = value;
  }
  return out;
}

async function fetchHop(
  url: URL,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  extraHeaders?: Record<string, string>,
): Promise<Hop> {
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      headers: { ...withoutHost(extraHeaders), accept: "application/json" },
      redirect: "manual",
      signal,
    });
  } catch (error) {
    throw transportError(error, signal);
  }
  let closed = false;
  const cancel = () => {
    if (closed) return;
    closed = true;
    void response.body?.cancel().catch(() => undefined);
  };
  return {
    status: response.status,
    headers: response.headers,
    cancel,
    readBody: async (maxBytes: number) => {
      try {
        return await readLimited(response, maxBytes);
      } catch (error) {
        cancel();
        throw error;
      }
    },
  };
}

export interface SafeFetchResult {
  response: Response;
  bytes: Uint8Array;
  finalUrl: string;
}

export async function safeFetchJsonBytes(
  rawUrl: string,
  fetchImpl?: typeof fetch,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const dnsLookup = options.dnsLookup ?? defaultManifestLookup(options.signal);
  const connect = options.connect ?? tls.connect;
  const acceptMediaType = options.acceptMediaType ?? isJsonMediaType;
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.signal?.aborted) throw new Error("manifest_timeout");
    const pinned = await pinHttpsUrl(current, dnsLookup);
    if (options.signal?.aborted) throw new Error("manifest_timeout");
    tracePin(
      { hop, hostname: pinned.hostname, address: pinned.address, family: pinned.family },
      options.onPin,
    );
    const signal = attemptSignal(timeoutMs, options.signal);
    const extraHeaders = hop === 0 ? options.initialHeaders : undefined;
    const result = fetchImpl
      ? await fetchHop(pinned.url, fetchImpl, signal, extraHeaders)
      : await pinnedHop(pinned, { connect, ca: options.ca, signal, timeoutMs, extraHeaders });

    try {
      if (isRedirect(result.status)) {
        result.cancel();
        if (hop === maxRedirects) throw new Error("manifest_redirect_limit");
        const location = result.headers.get("location");
        if (!location) throw new Error("manifest_redirect_missing_location");
        current = new URL(location, pinned.url).toString();
        continue;
      }

      const ok = result.status >= 200 && result.status < 300;
      if (ok && !acceptMediaType(result.headers.get("content-type"))) {
        result.cancel();
        throw new Error("manifest_content_type_rejected");
      }
      const bytes = ok ? await result.readBody(maxBytes) : new Uint8Array();
      if (!ok) result.cancel();
      const payload = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(payload).set(bytes);
      return {
        response: new Response(ok ? payload : null, { status: result.status, headers: result.headers }),
        bytes,
        finalUrl: pinned.url.toString(),
      };
    } catch (error) {
      result.cancel();
      throw error;
    }
  }
  throw new Error("manifest_redirect_limit");
}
