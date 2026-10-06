import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import tls from "node:tls";
import { afterAll, describe, expect, it } from "vitest";
import { verifyProofDeclaration } from "../src/manifest.js";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_REDIRECTS,
  assertPublicHttpsUrl,
  safeFetchJsonBytes,
  type PinnedSocketOptions,
  type PinnedTlsConnect,
} from "../src/safe-fetch.js";

type DnsLookup = typeof import("node:dns/promises").lookup;

const OWNER = "0x0000000000000000000000000000000000000003";
const PUBLIC_V4 = "93.184.216.34";
const PUBLIC_V4_B = "8.8.8.8";
const PUBLIC_V6 = "2606:4700:4700::1111";

interface SeenConnect {
  host: string;
  servername?: string;
  family?: number;
  rejectUnauthorized?: boolean;
  hostHeader?: string;
  path?: string;
  remoteAddress?: string;
}

interface ParsedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
}

function parseRequest(raw: string): ParsedRequest {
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

class ScriptedSocket extends Duplex {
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

function scriptedConnect(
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

function httpMessage(status: number, headers: Record<string, string>, body = ""): Buffer {
  const head = [`HTTP/1.1 ${status} PIN`];
  const lower = new Map(Object.keys(headers).map((key) => [key.toLowerCase(), key]));
  if (body.length > 0 && !lower.has("content-length") && !lower.has("transfer-encoding")) {
    headers = { ...headers, "Content-Length": String(Buffer.byteLength(body)) };
  }
  for (const [key, value] of Object.entries(headers)) head.push(`${key}: ${value}`);
  head.push("Connection: close", "", body);
  return Buffer.from(head.join("\r\n"));
}

function jsonMessage(body: string, contentType = "application/json"): Buffer {
  return httpMessage(200, { "Content-Type": contentType }, body);
}

function dnsScript(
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

function manifestBody(name = "architect.ai4"): string {
  return JSON.stringify({
    schema_version: "ai4.proof-manifest.v1",
    subject: { name },
    issued_at: "2026-09-30T18:00:00Z",
    issuer: { type: "uns-name", name: "architect.ai4", owner: OWNER },
    artifact: {
      uri: "https://www.thesingulant.ai/proof/example.json",
      sha256: "a".repeat(64),
      media_type: "application/json",
    },
  });
}

describe("pinned manifest transport", () => {
  it("connects only to the validated address when a later lookup would rebind", async () => {
    const { lookup, counts } = dnsScript(
      { "example.test": [PUBLIC_V4] },
      { "example.test": ["127.0.0.1"] },
    );
    const { connect, seen, sockets } = scriptedConnect(() => jsonMessage("{\"ok\":true}"));
    const result = await safeFetchJsonBytes("https://example.test/manifest.json", undefined, {
      dnsLookup: lookup,
      connect,
    });
    expect(result.bytes).toEqual(new TextEncoder().encode("{\"ok\":true}"));
    expect(seen.map((item) => item.host)).toEqual([PUBLIC_V4]);
    expect(seen.map((item) => item.remoteAddress)).toEqual([PUBLIC_V4]);
    expect(sockets.map((socket) => socket.remoteAddress)).toEqual([PUBLIC_V4]);
    expect(counts.get("example.test")).toBe(1);
    expect(JSON.stringify(result)).not.toContain(PUBLIC_V4);
    expect(JSON.stringify(result)).not.toContain("127.0.0.1");
  });

  it("pins IPv4 and IPv6 connect targets and keeps the original Host and SNI", async () => {
    const cases = [
      { host: "ipv4.test", address: PUBLIC_V4, family: 4 },
      { host: "ipv6.test", address: PUBLIC_V6, family: 6 },
    ] as const;
    for (const item of cases) {
      const { lookup } = dnsScript({ [item.host]: [item.address] });
      const { connect, seen } = scriptedConnect(() => jsonMessage("{}"));
      await safeFetchJsonBytes(`https://${item.host}/a?q=1`, undefined, { dnsLookup: lookup, connect });
      expect(seen).toEqual([
        expect.objectContaining({
          host: item.address,
          family: item.family,
          servername: item.host,
          rejectUnauthorized: true,
          hostHeader: item.host,
          path: "/a?q=1",
        }),
      ]);
    }
  });

  it("sends user-agent ai4-resolver/0.1 and keeps Host, SNI, and the validated socket target", async () => {
    const { lookup } = dnsScript({ "example.test": [PUBLIC_V4] });
    let parsed: ParsedRequest | undefined;
    const { connect, seen, sockets } = scriptedConnect((_record, request) => {
      parsed = request;
      return jsonMessage("{}");
    });
    await safeFetchJsonBytes("https://example.test/manifest.json", undefined, {
      dnsLookup: lookup,
      connect,
    });
    expect(parsed?.headers["user-agent"]).toBe("ai4-resolver/0.1");
    expect(parsed?.headers.host).toBe("example.test");
    expect(seen).toEqual([
      expect.objectContaining({
        host: PUBLIC_V4,
        servername: "example.test",
        hostHeader: "example.test",
        remoteAddress: PUBLIC_V4,
      }),
    ]);
    expect(sockets.map((socket) => socket.remoteAddress)).toEqual([PUBLIC_V4]);
  });

  it("uses a public answer from a mixed set and rejects an all-private set", async () => {
    const mixed = dnsScript({
      "mixed.test": ["10.0.0.1", "127.0.0.1", PUBLIC_V4, PUBLIC_V4_B, "169.254.169.254"],
    });
    const mixedConnect = scriptedConnect(() => jsonMessage("{}"));
    await safeFetchJsonBytes("https://mixed.test/x", undefined, {
      dnsLookup: mixed.lookup,
      connect: mixedConnect.connect,
    });
    expect(mixedConnect.seen.map((item) => item.host)).toEqual([PUBLIC_V4]);

    const priv = dnsScript({
      "priv.test": ["10.0.0.1", "127.0.0.1", "169.254.169.254", "::1"],
    });
    const privConnect = scriptedConnect(() => jsonMessage("{}"));
    await expect(
      safeFetchJsonBytes("https://priv.test/x", undefined, { dnsLookup: priv.lookup, connect: privConnect.connect }),
    ).rejects.toThrow("manifest_host_rejected");
    expect(privConnect.seen).toEqual([]);
    const unavailable = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://priv.test/x",
      "ai4.proof.sha256": "b".repeat(64),
    }, undefined, { owner: OWNER, dnsLookup: priv.lookup, connect: privConnect.connect });
    expect(unavailable.status).toBe("unavailable");
    expect(JSON.stringify(unavailable)).not.toContain("10.0.0.1");
  });

  it("rejects literal private, documentation, and test-net targets before connect", async () => {
    const literals = [
      "https://127.0.0.1/x",
      "https://10.0.0.1/x",
      "https://169.254.169.254/latest",
      "https://[::1]/x",
      "https://[::ffff:7f00:1]/x",
      "https://192.0.2.1/x",
      "https://198.51.100.1/x",
      "https://203.0.113.1/x",
      "https://localhost/x",
      "http://example.test/x",
      "https://user:pass@example.test/x",
    ];
    for (const raw of literals) {
      const { connect, seen } = scriptedConnect(() => jsonMessage("{}"));
      const { lookup } = dnsScript({ "example.test": [PUBLIC_V4] });
      await expect(safeFetchJsonBytes(raw, undefined, { dnsLookup: lookup, connect })).rejects.toThrow();
      expect(seen).toEqual([]);
    }
  });

  it("re-resolves and re-pins each redirect hop", async () => {
    const { lookup, counts } = dnsScript(
      { "alpha.test": [PUBLIC_V4], "beta.test": [PUBLIC_V4_B] },
      { "alpha.test": ["127.0.0.1"], "beta.test": ["10.0.0.1"] },
    );
    const { connect, seen } = scriptedConnect((record) => {
      if (record.host === PUBLIC_V4) {
        return httpMessage(302, { Location: "https://beta.test/final" });
      }
      return jsonMessage("{\"hop\":\"beta\"}");
    });
    const result = await safeFetchJsonBytes("https://alpha.test/start", undefined, { dnsLookup: lookup, connect });
    expect(result.finalUrl).toBe("https://beta.test/final");
    expect(seen.map((item) => item.host)).toEqual([PUBLIC_V4, PUBLIC_V4_B]);
    expect(seen.map((item) => item.servername)).toEqual(["alpha.test", "beta.test"]);
    expect(seen.map((item) => item.hostHeader)).toEqual(["alpha.test", "beta.test"]);
    expect(counts.get("alpha.test")).toBe(1);
    expect(counts.get("beta.test")).toBe(1);
  });

  it("rejects redirects to private, localhost, and link-local targets", async () => {
    const locations = [
      "https://10.0.0.1/secret",
      "https://127.0.0.1/secret",
      "https://localhost/secret",
      "https://169.254.169.254/latest/meta-data",
      "https://evil.test/secret",
      "https://[::1]/secret",
    ];
    for (const location of locations) {
      const { lookup } = dnsScript(
        { "alpha.test": [PUBLIC_V4], "evil.test": ["169.254.169.254"] },
      );
      const { connect, seen } = scriptedConnect(() => httpMessage(302, { Location: location }));
      await expect(
        safeFetchJsonBytes("https://alpha.test/start", undefined, { dnsLookup: lookup, connect }),
      ).rejects.toThrow("manifest_host_rejected");
      expect(seen.map((item) => item.host)).toEqual([PUBLIC_V4]);
    }
  });

  it("enforces the redirect cap and destroys redirect sockets", async () => {
    expect(DEFAULT_MAX_REDIRECTS).toBe(5);
    const { lookup } = dnsScript({ "alpha.test": [PUBLIC_V4] });
    const limited = scriptedConnect(() => httpMessage(302, { Location: "https://alpha.test/next" }));
    await expect(
      safeFetchJsonBytes("https://alpha.test/start", undefined, {
        dnsLookup: lookup,
        connect: limited.connect,
        maxRedirects: 2,
      }),
    ).rejects.toThrow("manifest_redirect_limit");
    expect(limited.seen).toHaveLength(3);
    expect(limited.sockets.every((socket) => socket.destroyedByPin)).toBe(true);

    let hops = 0;
    const allowed = scriptedConnect(() => {
      hops += 1;
      if (hops <= 5) return httpMessage(302, { Location: `https://alpha.test/h${hops}` });
      return jsonMessage("{}");
    });
    const ok = await safeFetchJsonBytes("https://alpha.test/start", undefined, {
      dnsLookup: lookup,
      connect: allowed.connect,
    });
    expect(ok.finalUrl).toBe("https://alpha.test/h5");
    expect(allowed.seen).toHaveLength(6);

    const tooMany = scriptedConnect(() => httpMessage(302, { Location: "https://alpha.test/again" }));
    await expect(
      safeFetchJsonBytes("https://alpha.test/start", undefined, {
        dnsLookup: lookup,
        connect: tooMany.connect,
      }),
    ).rejects.toThrow("manifest_redirect_limit");
    expect(tooMany.seen).toHaveLength(6);
  });

  it("rejects the wrong media type, an oversized body, and a stalled socket", async () => {
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBe(12_000);
    expect(DEFAULT_MAX_MANIFEST_BYTES).toBe(256 * 1024);
    const { lookup } = dnsScript({ "example.test": [PUBLIC_V4] });

    const typed = scriptedConnect(() => httpMessage(200, { "Content-Type": "text/html" }, "<html></html>"));
    await expect(
      safeFetchJsonBytes("https://example.test/x", undefined, { dnsLookup: lookup, connect: typed.connect }),
    ).rejects.toThrow("manifest_content_type_rejected");
    expect(typed.sockets.every((socket) => socket.destroyedByPin)).toBe(true);

    const plus = scriptedConnect(() => jsonMessage("{}", "application/ai4+json; charset=utf-8"));
    const plusResult = await safeFetchJsonBytes("https://example.test/x", undefined, {
      dnsLookup: lookup,
      connect: plus.connect,
    });
    expect(plusResult.bytes).toEqual(new Uint8Array([0x7b, 0x7d]));

    const sized = scriptedConnect(() => httpMessage(200, {
      "Content-Type": "application/json",
      "Content-Length": "20",
    }, "x".repeat(20)));
    await expect(
      safeFetchJsonBytes("https://example.test/x", undefined, {
        dnsLookup: lookup,
        connect: sized.connect,
        maxBytes: 10,
      }),
    ).rejects.toThrow("manifest_too_large");
    expect(sized.sockets.every((socket) => socket.destroyedByPin)).toBe(true);

    const chunked = scriptedConnect(() => Buffer.from(
      "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n14\r\nxxxxxxxxxxxxxxxxxxxx\r\n0\r\n\r\n",
    ));
    await expect(
      safeFetchJsonBytes("https://example.test/x", undefined, {
        dnsLookup: lookup,
        connect: chunked.connect,
        maxBytes: 10,
      }),
    ).rejects.toThrow("manifest_too_large");

    const stalled = scriptedConnect(() => null);
    await expect(
      safeFetchJsonBytes("https://example.test/x", undefined, {
        dnsLookup: lookup,
        connect: stalled.connect,
        timeoutMs: 50,
      }),
    ).rejects.toThrow("manifest_timeout");
    expect(stalled.sockets.every((socket) => socket.destroyedByPin)).toBe(true);
    const timed = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.test/x",
      "ai4.proof.sha256": "c".repeat(64),
    }, undefined, {
      owner: OWNER,
      dnsLookup: lookup,
      connect: scriptedConnect(() => null).connect,
      timeoutMs: 50,
    });
    expect(timed.status).toBe("unavailable");
    expect(JSON.stringify(timed)).not.toContain(PUBLIC_V4);
  });

  it("decodes gzip before hashing and ignores proxy environment variables", async () => {
    const { gzipSync } = await import("node:zlib");
    const body = manifestBody();
    const digest = createHash("sha256").update(body).digest("hex");
    const gz = gzipSync(Buffer.from(body));
    const { lookup } = dnsScript(
      { "example.test": [PUBLIC_V4] },
      { "example.test": ["127.0.0.1"] },
    );
    const previous = {
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      HTTP_PROXY: process.env.HTTP_PROXY,
      ALL_PROXY: process.env.ALL_PROXY,
      https_proxy: process.env.https_proxy,
      http_proxy: process.env.http_proxy,
    };
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    process.env.HTTP_PROXY = "http://10.0.0.1:9";
    process.env.ALL_PROXY = "http://169.254.169.254:9";
    process.env.https_proxy = "http://127.0.0.1:9";
    process.env.http_proxy = "http://10.0.0.1:9";
    try {
      const { connect, seen } = scriptedConnect(() => Buffer.concat([
        Buffer.from(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${gz.length}\r\nConnection: close\r\n\r\n`,
        ),
        gz,
      ]));
      const verified = await verifyProofDeclaration("architect.ai4", {
        "ai4.proof": "https://example.test/manifest.json",
        "ai4.proof.sha256": digest,
      }, undefined, { owner: OWNER, dnsLookup: lookup, connect });
      expect(verified.status).toBe("verified");
      expect(verified.computed_sha256).toBe(digest);
      expect(seen.map((item) => item.host)).toEqual([PUBLIC_V4]);
      expect(seen[0]?.hostHeader).toBe("example.test");
      expect(JSON.stringify(verified)).not.toContain(PUBLIC_V4);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("pinned TLS identity", () => {
  const dir = mkdtempSync(join(tmpdir(), "ai4-pin-tls-"));
  const snis: string[] = [];
  let server: tls.Server;
  let port = 0;
  let mode: "ok" | "wrong" | "untrusted" = "ok";

  function writeCnf(name: string, cn: string, ca: boolean): void {
    writeFileSync(join(dir, name), `[req]
distinguished_name=dn
x509_extensions=ext
req_extensions=ext
prompt=no
[dn]
CN=${cn}
[ext]
subjectAltName=DNS:${cn}
basicConstraints=${ca ? "critical,CA:TRUE" : "CA:FALSE"}
`);
  }

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("checks the certificate for the original hostname and fails closed otherwise", async () => {
    writeCnf("ca.cnf", "ai4-test-ca.invalid", true);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-config", "ca.cnf"], { cwd: dir });
    const issue = (name: string, cn: string) => {
      writeCnf(`${name}.cnf`, cn, false);
      execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-config", `${name}.cnf`], { cwd: dir });
      execFileSync("openssl", ["x509", "-req", "-in", `${name}.csr`, "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", `${name}.crt`, "-days", "2", "-copy_extensions", "copy"], { cwd: dir });
    };
    issue("ok", "example.test");
    issue("wrong", "wrong.test");
    writeCnf("untrusted.cnf", "example.test", false);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "untrusted.key", "-out", "untrusted.crt", "-days", "2", "-config", "untrusted.cnf"], { cwd: dir });

    const material = {
      ok: { cert: readFileSync(join(dir, "ok.crt")), key: readFileSync(join(dir, "ok.key")) },
      wrong: { cert: readFileSync(join(dir, "wrong.crt")), key: readFileSync(join(dir, "wrong.key")) },
      untrusted: { cert: readFileSync(join(dir, "untrusted.crt")), key: readFileSync(join(dir, "untrusted.key")) },
    };
    server = tls.createServer({
      SNICallback: (_hostname, cb) => {
        const selected = material[mode];
        cb(null, tls.createSecureContext(selected));
      },
      cert: material.ok.cert,
      key: material.ok.key,
    }, (socket) => {
      const serverName = socket.servername;
      snis.push(typeof serverName === "string" ? serverName : "");
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        if (Buffer.concat(chunks).includes(Buffer.from("\r\n\r\n"))) {
          const body = "{\"tls\":true}";
          socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    port = typeof address === "object" && address ? address.port : 0;

    const { lookup } = dnsScript({ "example.test": [PUBLIC_V4] });
    const recorded: SeenConnect[] = [];
    const connect: PinnedTlsConnect = (options) => {
      recorded.push({
        host: String(options.host),
        servername: options.servername,
        family: options.family,
        rejectUnauthorized: options.rejectUnauthorized,
      });
      if (options.rejectUnauthorized === false) {
        throw new Error("insecure tls refused");
      }
      return tls.connect({
        host: "127.0.0.1",
        port,
        servername: options.servername,
        rejectUnauthorized: true,
        ca: options.ca,
      });
    };
    const ca = readFileSync(join(dir, "ca.crt"));

    mode = "ok";
    const ok = await safeFetchJsonBytes("https://example.test/manifest.json", undefined, {
      dnsLookup: lookup,
      connect,
      ca,
    });
    expect(new TextDecoder().decode(ok.bytes)).toBe("{\"tls\":true}");
    expect(recorded.map((item) => item.host)).toEqual([PUBLIC_V4]);
    expect(recorded[0]).toMatchObject({ servername: "example.test", rejectUnauthorized: true, family: 4 });
    expect(snis[0]).toBe("example.test");

    mode = "wrong";
    await expect(
      safeFetchJsonBytes("https://example.test/manifest.json", undefined, { dnsLookup: lookup, connect, ca }),
    ).rejects.toThrow("manifest_transport_failed");
    const wrong = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.test/manifest.json",
      "ai4.proof.sha256": "d".repeat(64),
    }, undefined, { owner: OWNER, dnsLookup: lookup, connect, ca });
    expect(wrong.status).toBe("unavailable");

    mode = "untrusted";
    await expect(
      safeFetchJsonBytes("https://example.test/manifest.json", undefined, { dnsLookup: lookup, connect }),
    ).rejects.toThrow("manifest_transport_failed");
    const untrusted = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.test/manifest.json",
      "ai4.proof.sha256": "d".repeat(64),
    }, undefined, { owner: OWNER, dnsLookup: lookup, connect });
    expect(untrusted.status).toBe("unavailable");
    expect(recorded.every((item) => item.host === PUBLIC_V4)).toBe(true);
    expect(recorded.every((item) => item.rejectUnauthorized === true)).toBe(true);
    expect(snis.every((name) => name === "example.test")).toBe(true);
  });
});

describe("pinned policy helpers", () => {
  it("still rejects non-https URLs before DNS", async () => {
    const { lookup, counts } = dnsScript({ "example.com": [PUBLIC_V4] });
    await expect(assertPublicHttpsUrl("http://example.com/x", lookup)).rejects.toThrow("manifest_url_rejected");
    await expect(assertPublicHttpsUrl("https://user@example.com/x", lookup)).rejects.toThrow("manifest_url_rejected");
    await expect(assertPublicHttpsUrl("https://example.com/x", lookup)).resolves.toBeInstanceOf(URL);
    expect(counts.get("example.com")).toBe(1);
  });
});
