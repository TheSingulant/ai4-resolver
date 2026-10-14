import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { AbiCoder, Interface } from "ethers";
import { afterAll, describe, expect, it } from "vitest";
import { fetchRegistrationDocument, readIdentityOnChain } from "../src/erc8004.js";
import type { PinnedTlsConnect } from "../src/safe-fetch.js";
import type { AgentPointer } from "../src/types.js";
import { dnsScript, httpMessage, jsonMessage, scriptedConnect, type DnsLookup } from "./pinned-harness.js";

const PUBLIC_V4 = "93.184.216.34";
const PUBLIC_V4_B = "8.8.8.8";
const PUBLIC_V6 = "2606:4700:4700::1111";
const DOC = JSON.stringify({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: "agent" });
const URL_A = "https://reg.example.test/agent.json";

function neverDns(): { lookup: DnsLookup; calls: string[] } {
  const calls: string[] = [];
  const lookup = (async (hostname: string) => {
    calls.push(hostname);
    throw new Error("dns must not be called");
  }) as unknown as DnsLookup;
  return { lookup, calls };
}

function noConnect(): { connect: PinnedTlsConnect; count: () => number } {
  let n = 0;
  return {
    connect: () => {
      n += 1;
      throw new Error("connect must not be called");
    },
    count: () => n,
  };
}

describe("registration document retrieval uses the pinned client", () => {
  it("1. fetches a public https document through the validated address", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    const { connect, seen } = scriptedConnect(() => jsonMessage(DOC));
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).resolves.toMatchObject({ name: "agent" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ host: PUBLIC_V4, servername: "reg.example.test", rejectUnauthorized: true, family: 4 });
    expect(seen[0]?.hostHeader).toBe("reg.example.test");
  });

  it("2-3. rejects http and userinfo before DNS or connect", async () => {
    const dns = neverDns();
    const net = noConnect();
    await expect(
      fetchRegistrationDocument("http://reg.example.test/a.json", { dnsLookup: dns.lookup, connect: net.connect }),
    ).rejects.toThrow(/scheme/);
    await expect(
      fetchRegistrationDocument("https://user:pass@reg.example.test/a.json", { dnsLookup: dns.lookup, connect: net.connect }),
    ).rejects.toThrow("registration_url_rejected");
    await expect(
      fetchRegistrationDocument("https://user@reg.example.test/a.json", { dnsLookup: dns.lookup, connect: net.connect }),
    ).rejects.toThrow("registration_url_rejected");
    expect(dns.calls).toEqual([]);
    expect(net.count()).toBe(0);
  });

  it.each([
    ["4. loopback v4 literal", "https://127.0.0.1/a.json"],
    ["4. loopback v4 short form", "https://127.1/a.json"],
    ["4. loopback v4 decimal", "https://2130706433/a.json"],
    ["4. loopback v4 hex", "https://0x7f000001/a.json"],
    ["4. loopback v4 octal", "https://0177.0.0.1/a.json"],
    ["5. private v4", "https://10.1.2.3/a.json"],
    ["5. private v4 192.168", "https://192.168.1.1/a.json"],
    ["6. link-local metadata", "https://169.254.169.254/latest"],
    ["7. ::1", "https://[::1]/a.json"],
    ["8. unique local v6", "https://[fd00::1]/a.json"],
    ["8. link-local v6", "https://[fe80::1]/a.json"],
    ["8. IPv4-mapped loopback", "https://[::ffff:127.0.0.1]/a.json"],
    ["8. IPv4-mapped private hex", "https://[::ffff:a00:1]/a.json"],
    ["localhost name", "https://localhost/a.json"],
    ["localhost trailing dot", "https://localhost./a.json"],
    ["sub.localhost", "https://x.localhost/a.json"],
  ])("%s is rejected before connect", async (_label, url) => {
    const dns = neverDns();
    const net = noConnect();
    await expect(fetchRegistrationDocument(url, { dnsLookup: dns.lookup, connect: net.connect })).rejects.toThrow(
      /^registration_(host|url)_rejected$/,
    );
    expect(net.count()).toBe(0);
  });

  it.each([
    ["loopback", ["127.0.0.1"]],
    ["private", ["10.0.0.7", "192.168.0.2"]],
    ["link-local", ["169.254.169.254"]],
    ["v6 loopback and mapped", ["::1", "::ffff:10.0.0.1"]],
    ["cgnat and benchmark", ["100.64.0.1", "198.18.0.1"]],
  ])("rejects a hostname whose DNS answers are all %s", async (_label, answers) => {
    const { lookup } = dnsScript({ "reg.example.test": answers });
    const net = noConnect();
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect: net.connect })).rejects.toThrow(
      "registration_host_rejected",
    );
    expect(net.count()).toBe(0);
  });

  it("9. pins the first public answer from a mixed set and supports IPv6", async () => {
    const { lookup } = dnsScript({ "reg.example.test": ["10.0.0.1", PUBLIC_V4, PUBLIC_V4_B], "v6.example.test": [PUBLIC_V6] });
    const { connect, seen } = scriptedConnect(() => jsonMessage(DOC));
    await fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect });
    await fetchRegistrationDocument("https://v6.example.test/a.json", { dnsLookup: lookup, connect });
    expect(seen.map((s) => [s.host, s.family])).toEqual([[PUBLIC_V4, 4], [PUBLIC_V6, 6]]);
  });

  it("10. follows a redirect to a public https host and re-pins that hop", async () => {
    const { lookup, counts } = dnsScript({ "reg.example.test": [PUBLIC_V4], "cdn.example.test": [PUBLIC_V4_B] });
    const { connect, seen } = scriptedConnect((record) =>
      record.host === PUBLIC_V4
        ? httpMessage(302, { Location: "https://cdn.example.test/final.json" })
        : jsonMessage(DOC),
    );
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).resolves.toMatchObject({ name: "agent" });
    expect(seen.map((s) => [s.host, s.servername, s.hostHeader])).toEqual([
      [PUBLIC_V4, "reg.example.test", "reg.example.test"],
      [PUBLIC_V4_B, "cdn.example.test", "cdn.example.test"],
    ]);
    expect(counts.get("cdn.example.test")).toBe(1);
  });

  it.each([
    ["localhost", "https://localhost/x.json"],
    ["private literal", "https://10.0.0.1/x.json"],
    ["metadata", "https://169.254.169.254/x"],
    ["http downgrade", "http://cdn.example.test/x.json"],
    ["private by DNS", "https://internal.example.test/x.json"],
    ["userinfo", "https://a:b@cdn.example.test/x.json"],
  ])("11. rejects a redirect to %s without connecting", async (_label, location) => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4], "internal.example.test": ["10.9.9.9"], "cdn.example.test": [PUBLIC_V4_B] });
    const { connect, seen } = scriptedConnect(() => httpMessage(302, { Location: location }));
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).rejects.toThrow(
      /^registration_(host|url)_rejected$/,
    );
    expect(seen.map((s) => s.host)).toEqual([PUBLIC_V4]);
  });

  it("12. fails when the redirect cap is exceeded, including a loop", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    const { connect, seen, sockets } = scriptedConnect(() => httpMessage(302, { Location: URL_A }));
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).rejects.toThrow(
      "registration_redirect_limit",
    );
    expect(seen.length).toBe(6);
    expect(sockets.every((s) => s.destroyed)).toBe(true);
  });

  it("13. a DNS answer change after validation cannot redirect the socket", async () => {
    const { lookup, counts } = dnsScript({ "reg.example.test": [PUBLIC_V4] }, { "reg.example.test": ["127.0.0.1"] });
    const { connect, seen } = scriptedConnect(() => jsonMessage(DOC));
    await fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect });
    expect(counts.get("reg.example.test")).toBe(1);
    expect(seen.map((s) => s.host)).toEqual([PUBLIC_V4]);
  });

  it("14. an abort cancels a pending fetch and destroys the socket", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    const { connect, sockets } = scriptedConnect(() => null);
    const controller = new AbortController();
    const pending = fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect, signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toThrow("registration_timeout");
    expect(sockets.every((s) => s.destroyed)).toBe(true);
  });

  it("16. rejects an oversized body by header and by streamed length", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    const big = "x".repeat(512_001);
    const byHeader = scriptedConnect(() =>
      httpMessage(200, { "Content-Type": "application/json", "Content-Length": "600000" }, "{}"),
    );
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect: byHeader.connect })).rejects.toThrow(
      "registration_too_large",
    );
    const byStream = scriptedConnect(() =>
      httpMessage(200, { "Content-Type": "application/json", "Transfer-Encoding": "chunked" },
        `${big.length.toString(16)}\r\n${big}\r\n0\r\n\r\n`),
    );
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect: byStream.connect })).rejects.toThrow(
      "registration_too_large",
    );
  });

  it("16. bounds decompressed size, not just wire size", async () => {
    const { gzipSync } = await import("node:zlib");
    const bomb = gzipSync(Buffer.alloc(2_000_000, 0x20));
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    const { connect } = scriptedConnect(() =>
      Buffer.concat([
        Buffer.from(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${bomb.length}\r\nConnection: close\r\n\r\n`,
        ),
        bomb,
      ]),
    );
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).rejects.toThrow("registration_too_large");
  });

  it("17. rejects HTML and other non-JSON media types; accepts JSON, text/plain, octet-stream", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    for (const type of ["text/html", "application/xml", "image/png"]) {
      const { connect } = scriptedConnect(() => jsonMessage(DOC, type));
      await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).rejects.toThrow(
        "registration_content_type_rejected",
      );
    }
    for (const type of ["application/json; charset=utf-8", "application/ld+json", "text/plain", "application/octet-stream"]) {
      const { connect } = scriptedConnect(() => jsonMessage(DOC, type));
      await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).resolves.toMatchObject({ name: "agent" });
    }
  });

  it("19. proxy environment variables cannot redirect the connection", async () => {
    const keys = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy"];
    const previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    process.env.HTTP_PROXY = "http://10.0.0.1:9";
    process.env.ALL_PROXY = "http://169.254.169.254:9";
    process.env.https_proxy = "http://127.0.0.1:9";
    process.env.http_proxy = "http://10.0.0.1:9";
    process.env.all_proxy = "http://169.254.169.254:9";
    process.env.NO_PROXY = "*";
    process.env.no_proxy = "*";
    try {
      const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
      const { connect, seen } = scriptedConnect(() => jsonMessage(DOC));
      await fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect });
      expect(seen.map((s) => s.host)).toEqual([PUBLIC_V4]);
      expect(seen[0]?.hostHeader).toBe("reg.example.test");
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("preserves the local data: URI behavior and maps ipfs:// to the fixed gateway through the pin", async () => {
    const data = `data:application/json;base64,${Buffer.from(DOC).toString("base64")}`;
    const dns = neverDns();
    await expect(fetchRegistrationDocument(data, { dnsLookup: dns.lookup })).resolves.toMatchObject({ name: "agent" });
    expect(dns.calls).toEqual([]);
    const { lookup, counts } = dnsScript({ "ipfs.io": [PUBLIC_V4] });
    const { connect, seen } = scriptedConnect(() => jsonMessage(DOC, "text/plain"));
    await fetchRegistrationDocument("ipfs://bafyexample/agent.json", { dnsLookup: lookup, connect });
    expect(counts.get("ipfs.io")).toBe(1);
    expect(seen[0]).toMatchObject({ host: PUBLIC_V4, servername: "ipfs.io", hostHeader: "ipfs.io", path: "/ipfs/bafyexample/agent.json" });
  });
});

describe("registration fetch TLS identity", () => {
  const dir = mkdtempSync(join(tmpdir(), "ai4-reg-tls-"));
  let server: tls.Server | undefined;
  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("18. validates the certificate for the original hostname and fails closed on mismatch", async () => {
    const cnf = (name: string, cn: string, ca: boolean) =>
      writeFileSync(
        join(dir, name),
        `[req]\ndistinguished_name=dn\nx509_extensions=ext\nreq_extensions=ext\nprompt=no\n[dn]\nCN=${cn}\n[ext]\nsubjectAltName=DNS:${cn}\nbasicConstraints=${ca ? "critical,CA:TRUE" : "CA:FALSE"}\n`,
      );
    cnf("ca.cnf", "ai4-reg-ca.invalid", true);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-config", "ca.cnf"], { cwd: dir, stdio: "ignore" });
    for (const [name, cn] of [["ok", "reg.example.test"], ["wrong", "other.example.test"]]) {
      cnf(`${name}.cnf`, cn, false);
      execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-config", `${name}.cnf`], { cwd: dir, stdio: "ignore" });
      execFileSync("openssl", ["x509", "-req", "-in", `${name}.csr`, "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", `${name}.crt`, "-days", "2", "-copy_extensions", "copy"], { cwd: dir, stdio: "ignore" });
    }
    let mode: "ok" | "wrong" = "ok";
    const material = (m: "ok" | "wrong") => ({ cert: readFileSync(join(dir, `${m}.crt`)), key: readFileSync(join(dir, `${m}.key`)) });
    const snis: string[] = [];
    server = tls.createServer(
      { ...material("ok"), SNICallback: (_name, cb) => cb(null, tls.createSecureContext(material(mode))) },
      (socket) => {
        snis.push(String(socket.servername));
        socket.once("data", () => {
          socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${DOC.length}\r\nConnection: close\r\n\r\n${DOC}`);
        });
      },
    );
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const pinnedHosts: string[] = [];
    const connect: PinnedTlsConnect = (options) => {
      pinnedHosts.push(String(options.host));
      if (options.rejectUnauthorized !== true) throw new Error("insecure tls refused");
      return tls.connect({ host: "127.0.0.1", port, servername: options.servername, rejectUnauthorized: true, ca: options.ca });
    };
    const ca = readFileSync(join(dir, "ca.crt"));
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect, ca })).resolves.toMatchObject({ name: "agent" });
    mode = "wrong";
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect, ca })).rejects.toThrow(
      "registration_transport_failed",
    );
    await expect(fetchRegistrationDocument(URL_A, { dnsLookup: lookup, connect })).rejects.toThrow(
      "registration_transport_failed",
    );
    expect(pinnedHosts.every((h) => h === PUBLIC_V4)).toBe(true);
    expect(snis.every((name) => name === "reg.example.test")).toBe(true);
  });
});

describe("registration fetch inside readIdentityOnChain", () => {
  const iface = new Interface([
    "function ownerOf(uint256 tokenId) view returns (address)",
    "function tokenURI(uint256 tokenId) view returns (string)",
    "function getAgentWallet(uint256 agentId) view returns (address)",
  ]);
  const OWNER = "0x0000000000000000000000000000000000000003";
  const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";

  function rpcServer(tokenUri: string): http.Server {
    const coder = AbiCoder.defaultAbiCoder();
    return http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number; method: string; params: Array<{ data?: string }> };
        let result = "0x";
        if (body.method === "eth_getCode") result = "0x6080";
        if (body.method === "eth_call") {
          const selector = String(body.params[0]?.data).slice(0, 10);
          if (selector === iface.getFunction("ownerOf")!.selector) result = coder.encode(["address"], [OWNER]);
          if (selector === iface.getFunction("tokenURI")!.selector) result = coder.encode(["string"], [tokenUri]);
          if (selector === iface.getFunction("getAgentWallet")!.selector) result = coder.encode(["address"], [OWNER]);
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      });
    });
  }

  async function withRpc<T>(tokenUri: string, run: (rpcUrl: string) => Promise<T>): Promise<T> {
    const server = rpcServer(tokenUri);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  const pointer: AgentPointer = {
    caip19: `eip155:137/erc721:${REGISTRY}/7`,
    agentRegistry: `eip155:137:${REGISTRY}`,
    agentId: "7",
    chainId: "137",
    registry: REGISTRY,
    sourceKeys: ["agent.erc8004"],
    notes: [],
  };

  it("20. a private tokenURI target fails through the existing identity error path without leaking details", async () => {
    const { lookup } = dnsScript({ "internal.example.test": ["10.20.30.40"] });
    const read = await withRpc("https://internal.example.test/agent.json", (rpcUrl) =>
      readIdentityOnChain(pointer, { rpcUrls: { "137": rpcUrl }, dnsLookup: lookup }),
    );
    expect(read.registration).toBeNull();
    expect(read.error).toBe("registration fetch failed (registration_host_rejected)");
    const text = JSON.stringify(read);
    expect(text).not.toContain("10.20.30.40");
    expect(text).not.toContain("manifest_");
    expect(text).not.toMatch(/\bat\s+\S+:\d+:\d+/);
  });

  it("15. the verifier budget signal reaches the registration fetch", async () => {
    const { lookup } = dnsScript({ "reg.example.test": [PUBLIC_V4] });
    let seenSignal: AbortSignal | undefined;
    let reached: () => void = () => {};
    const atFetch = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const hanging = ((_: string, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      reached();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    }) as typeof fetch;
    const budget = new AbortController();
    await withRpc(URL_A, async (rpcUrl) => {
      const pending = readIdentityOnChain(pointer, {
        rpcUrls: { "137": rpcUrl },
        dnsLookup: lookup,
        fetchImpl: hanging,
        signal: budget.signal,
      });
      await atFetch;
      budget.abort();
      await expect(pending).rejects.toBeTruthy();
      expect(seenSignal?.aborted).toBe(true);
    });
  });
});
