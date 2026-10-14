import { Duplex } from "node:stream";
import type tls from "node:tls";
import type { PinnedSocketOptions, PinnedTlsConnect } from "../src/safe-fetch.js";

export type DnsLookup = typeof import("node:dns/promises").lookup;

export interface SeenConnect {
  host: string;
  servername?: string;
  family?: number;
  rejectUnauthorized?: boolean;
  hostHeader?: string;
  path?: string;
  remoteAddress?: string;
}

export interface ParsedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
}

export function parseRequest(raw: string): ParsedRequest {
  const [head] = raw.split("\r\n\r\n");
  const lines = head.split("\r\n");
  const [method = "", path = ""] = lines[0]?.split(" ") ?? [];
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(":");
    if (idx > 0) headers[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim();
  }
  return { method, path, headers };
}

export class ScriptedSocket extends Duplex {
  remoteAddress: string;
  remoteFamily: string;
  destroyedByPin = false;
  private buffered = Buffer.alloc(0);
  private replied = false;

  constructor(
    options: PinnedSocketOptions,
    private readonly respond: (request: ParsedRequest) => Buffer | null,
  ) {
    super();
    this.remoteAddress = String(options.host);
    this.remoteFamily = options.family === 6 ? "IPv6" : "IPv4";
    (this as unknown as { connecting: boolean }).connecting = false;
  }

  setTimeout(): this { return this; }
  setNoDelay(): this { return this; }
  setKeepAlive(): this { return this; }
  ref(): this { return this; }
  unref(): this { return this; }
  _read(): void {}

  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.buffered = Buffer.concat([this.buffered, Buffer.from(chunk)]);
    const text = this.buffered.toString("utf8");
    if (!text.includes("\r\n\r\n") || this.replied) {
      callback();
      return;
    }
    this.replied = true;
    const response = this.respond(parseRequest(text));
    callback();
    if (response) {
      process.nextTick(() => {
        this.push(response);
        this.push(null);
      });
    }
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.destroyedByPin = true;
    callback(error);
  }
}

export function scriptedConnect(
  respond: (seen: SeenConnect, request: ParsedRequest) => Buffer | null,
): { connect: PinnedTlsConnect; seen: SeenConnect[]; sockets: ScriptedSocket[] } {
  const seen: SeenConnect[] = [];
  const sockets: ScriptedSocket[] = [];
  const connect: PinnedTlsConnect = (options) => {
    const record: SeenConnect = {
      host: String(options.host),
      servername: options.servername,
      family: options.family,
      rejectUnauthorized: options.rejectUnauthorized,
      remoteAddress: String(options.host),
    };
    seen.push(record);
    const socket = new ScriptedSocket(options, (request) => {
      record.hostHeader = request.headers.host;
      record.path = request.path;
      return respond(record, request);
    });
    sockets.push(socket);
    return socket as unknown as tls.TLSSocket;
  };
  return { connect, seen, sockets };
}

export function httpMessage(status: number, headers: Record<string, string>, body = ""): Buffer {
  const head = [`HTTP/1.1 ${status} PIN`];
  const lower = new Map(Object.keys(headers).map((key) => [key.toLowerCase(), key]));
  if (body.length > 0 && !lower.has("content-length") && !lower.has("transfer-encoding")) {
    headers = { ...headers, "Content-Length": String(Buffer.byteLength(body)) };
  }
  for (const [key, value] of Object.entries(headers)) head.push(`${key}: ${value}`);
  head.push("Connection: close", "", body);
  return Buffer.from(head.join("\r\n"));
}

export function jsonMessage(body: string, contentType = "application/json"): Buffer {
  return httpMessage(200, { "Content-Type": contentType }, body);
}

export function dnsScript(
  answers: Record<string, string[]>,
  rebound: Record<string, string[]> = {},
): { lookup: DnsLookup; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const lookup = (async (hostname: string) => {
    const seen = counts.get(hostname) ?? 0;
    counts.set(hostname, seen + 1);
    const reboundTo = rebound[hostname];
    const selected = seen > 0 && reboundTo ? reboundTo : answers[hostname];
    if (!selected) throw new Error(`unexpected dns ${hostname}`);
    return selected.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  }) as unknown as DnsLookup;
  return { lookup, counts };
}

