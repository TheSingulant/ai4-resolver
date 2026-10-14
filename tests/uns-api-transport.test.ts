import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  MAX_UD_API_BYTES,
  UD_API_ORIGIN,
  fetchUdApiJson,
  readUns,
  readUnsViaProfileApi,
  readUnsViaResolutionApi,
} from "../src/uns.js";
import { dnsScript, httpMessage, jsonMessage, scriptedConnect } from "./pinned-harness.js";

const UD_HOST = "api.unstoppabledomains.com";
const UD_V4 = "104.18.10.1";
const KEY = "ud-test-secret-key-value";
const NAME = "example.ai4";
const OWNER = "0x000000000000000000000000000000000000dEaD";
const RESOLUTION = JSON.stringify({ meta: { owner: OWNER, networkId: 137, type: "Uns" }, records: { "crypto.ETH.address": OWNER } });
const PROFILE = JSON.stringify({ metadata: { owner: OWNER, networkId: 137, type: "Uns" }, records: {} });

function udDns(extra: Record<string, string[]> = {}) {
  return dnsScript({ [UD_HOST]: [UD_V4], "evil.example": ["93.184.216.34"], ...extra });
}

describe("Unstoppable API fixed-origin transport", () => {
  it("200 application/json is parsed through the pinned address with SNI preserved", async () => {
    const { lookup } = udDns();
    const { connect, seen } = scriptedConnect(() => jsonMessage(RESOLUTION));
    const out = await readUnsViaResolutionApi(NAME, KEY, { dnsLookup: lookup, connect });
    expect(out.source).toBe("resolution_api");
    expect(out.owner).toBe(OWNER);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ host: UD_V4, servername: UD_HOST, rejectUnauthorized: true });
    expect(seen[0]?.hostHeader).toBe(UD_HOST);
    expect(seen[0]?.path).toBe("/resolve/domains/example.ai4");
  });

  it("sends the bearer key only to the fixed origin, and the Profile API gets no Authorization", async () => {
    const { lookup } = udDns();
    const auths: Array<string | undefined> = [];
    const { connect } = scriptedConnect((_seen, req) => {
      auths.push(req.headers.authorization);
      return jsonMessage(req.path.startsWith("/profile/") ? PROFILE : RESOLUTION);
    });
    await readUnsViaResolutionApi(NAME, KEY, { dnsLookup: lookup, connect });
    await readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect });
    expect(auths).toEqual([`Bearer ${KEY}`, undefined]);
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`${status} is rejected and the Location target is never contacted`, async () => {
      const { lookup, counts } = udDns();
      const { connect, seen } = scriptedConnect(() => httpMessage(status, { Location: "https://evil.example/steal" }));
      const err = await readUnsViaResolutionApi(NAME, KEY, { dnsLookup: lookup, connect }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe("Unstoppable API request failed (ud_api_redirect_rejected)");
      expect((err as Error).message).not.toContain(KEY);
      expect(seen).toHaveLength(1);
      expect(counts.get("evil.example")).toBeUndefined();
    });
  }

  it("redirects to localhost or a private address are never contacted", async () => {
    for (const location of ["https://localhost/x", "https://127.0.0.1/x", "http://10.0.0.1/x"]) {
      const { lookup } = udDns();
      const { connect, seen } = scriptedConnect(() => httpMessage(302, { Location: location }));
      await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).rejects.toThrow("ud_api_redirect_rejected");
      expect(seen).toHaveLength(1);
    }
  });

  it("the fetchImpl test hook sees one request, manual redirect, and no Authorization on any second hop", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 307, headers: { location: "https://evil.example/" } });
    }) as unknown as typeof fetch;
    const { lookup } = udDns();
    await expect(readUnsViaResolutionApi(NAME, KEY, { fetchImpl: fake, dnsLookup: lookup })).rejects.toThrow("ud_api_redirect_rejected");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${UD_API_ORIGIN}/resolve/domains/example.ai4`);
    expect(calls[0]?.init?.redirect).toBe("manual");
  });

  it("rejects paths that would leave the fixed origin", async () => {
    for (const path of ["//evil.example/x", "https://evil.example/x", "x"]) {
      await expect(fetchUdApiJson(path)).rejects.toThrow("Unstoppable API path rejected");
    }
  });

  it("oversized bodies are rejected by header, by stream, and after decompression", async () => {
    const big = `{"a":"${"x".repeat(MAX_UD_API_BYTES)}"}`;
    const cases = [
      httpMessage(200, { "Content-Type": "application/json", "Content-Length": String(MAX_UD_API_BYTES + 1) }),
      httpMessage(200, { "Content-Type": "application/json", "Transfer-Encoding": "identity" }, big),
    ];
    for (const message of cases) {
      const { lookup } = udDns();
      const { connect } = scriptedConnect(() => message);
      await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).rejects.toThrow("ud_api_too_large");
    }
    const gz = gzipSync(Buffer.from(big));
    const { lookup } = udDns();
    const { connect } = scriptedConnect(() =>
      Buffer.concat([
        Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${gz.length}\r\nConnection: close\r\n\r\n`),
        gz,
      ]),
    );
    await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).rejects.toThrow("ud_api_too_large");
  });

  it("malformed JSON, missing content-type, text/html, text/plain and octet-stream are rejected", async () => {
    const bad = [
      jsonMessage("{not json"),
      httpMessage(200, {}, PROFILE),
      jsonMessage(PROFILE, "text/html"),
      jsonMessage(PROFILE, "text/plain"),
      jsonMessage(PROFILE, "application/octet-stream"),
    ];
    const expected = [/not JSON/, /content_type_rejected/, /content_type_rejected/, /content_type_rejected/, /content_type_rejected/];
    for (const [i, message] of bad.entries()) {
      const { lookup } = udDns();
      const { connect } = scriptedConnect(() => message);
      await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).rejects.toThrow(expected[i]);
    }
  });

  it("application/json with charset and application/problem+json are accepted", async () => {
    for (const type of ["application/json; charset=utf-8", "application/problem+json"]) {
      const { lookup } = udDns();
      const { connect } = scriptedConnect(() => jsonMessage(PROFILE, type));
      await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).resolves.toMatchObject({ source: "profile_api" });
    }
  });

  it("non-2xx statuses fail without leaking the key", async () => {
    const { lookup } = udDns();
    const { connect } = scriptedConnect(() => httpMessage(401, { "Content-Type": "application/json" }, '{"error":"bad key"}'));
    const err = (await readUnsViaResolutionApi(NAME, KEY, { dnsLookup: lookup, connect }).catch((e: Error) => e)) as Error;
    expect(err.message).toBe("Unstoppable API resolve returned HTTP 401");
    expect(`${err.message}${err.stack ?? ""}`).not.toContain(KEY);
  });

  it("the parent AbortSignal cancels a stalled request and destroys the socket", async () => {
    const { lookup } = udDns();
    const { connect, sockets } = scriptedConnect(() => null);
    const controller = new AbortController();
    const pending = readUnsViaResolutionApi(NAME, KEY, { dnsLookup: lookup, connect, signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    const err = (await pending.catch((e: Error) => e)) as Error;
    expect(err.message).toBe("Unstoppable API request failed (ud_api_timeout)");
    expect(err.message).not.toContain(KEY);
    expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  });

  it("the per-request timeout cancels a stalled request and destroys the socket", async () => {
    const { lookup } = udDns();
    const { connect, sockets } = scriptedConnect(() => null);
    const started = Date.now();
    await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect, timeoutMs: 60 })).rejects.toThrow("ud_api_timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  });

  it("an already-aborted signal never connects", async () => {
    const { lookup } = udDns();
    const { connect, seen } = scriptedConnect(() => jsonMessage(PROFILE));
    const controller = new AbortController();
    controller.abort();
    await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect, signal: controller.signal })).rejects.toThrow("ud_api_timeout");
    expect(seen).toHaveLength(0);
  });

  it("ignores proxy environment variables", async () => {
    const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, https_proxy: process.env.https_proxy };
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    process.env.https_proxy = "http://127.0.0.1:9";
    try {
      const { lookup } = udDns();
      const { connect, seen } = scriptedConnect(() => jsonMessage(PROFILE));
      await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).resolves.toMatchObject({ found: true });
      expect(seen[0]?.host).toBe(UD_V4);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("a DNS answer that is private for the UD host is rejected before connect", async () => {
    const { lookup } = dnsScript({ [UD_HOST]: ["127.0.0.1", "10.0.0.5"] });
    const { connect, seen } = scriptedConnect(() => jsonMessage(PROFILE));
    await expect(readUnsViaProfileApi(NAME, { dnsLookup: lookup, connect })).rejects.toThrow("ud_api_host_rejected");
    expect(seen).toHaveLength(0);
  });
});

describe("readUns fallback ordering is unchanged", () => {
  const deadRpc = "http://127.0.0.1:1";

  it("on-chain failure, then Resolution API, then Profile API", async () => {
    const { lookup } = udDns();
    const paths: string[] = [];
    const { connect } = scriptedConnect((_seen, req) => {
      paths.push(req.path);
      if (req.path.startsWith("/resolve/")) return httpMessage(503, { "Content-Type": "application/json" }, "{}");
      return jsonMessage(PROFILE);
    });
    const out = await readUns(NAME, { rpcUrl: deadRpc, udApiKey: KEY, dnsLookup: lookup, connect });
    expect(paths).toEqual(["/resolve/domains/example.ai4", "/profile/public/example.ai4"]);
    expect(out.source).toBe("profile_api");
    expect(JSON.stringify(out)).not.toContain(KEY);
    expect(out.notes.join(" ")).toContain("On-chain read failed first");
  });

  it("without a key the Resolution API is skipped", async () => {
    const { lookup } = udDns();
    const paths: string[] = [];
    const { connect } = scriptedConnect((_seen, req) => {
      paths.push(req.path);
      return jsonMessage(PROFILE);
    });
    await readUns(NAME, { rpcUrl: deadRpc, dnsLookup: lookup, connect });
    expect(paths).toEqual(["/profile/public/example.ai4"]);
  });

  it("a redirecting Resolution API still falls back to Profile, and the key never leaves the origin", async () => {
    const { lookup, counts } = udDns();
    const { connect } = scriptedConnect((_seen, req) =>
      req.path.startsWith("/resolve/") ? httpMessage(302, { Location: "https://evil.example/" }) : jsonMessage(PROFILE),
    );
    const out = await readUns(NAME, { rpcUrl: deadRpc, udApiKey: KEY, dnsLookup: lookup, connect });
    expect(out.source).toBe("profile_api");
    expect(counts.get("evil.example")).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it("when everything fails the error carries no key", async () => {
    const { lookup } = udDns();
    const { connect } = scriptedConnect(() => httpMessage(500, { "Content-Type": "application/json" }, "{}"));
    const err = (await readUns(NAME, { rpcUrl: deadRpc, udApiKey: KEY, dnsLookup: lookup, connect }).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("Unstoppable API profile returned HTTP 500");
    expect(err.message).not.toContain(KEY);
  });
});
