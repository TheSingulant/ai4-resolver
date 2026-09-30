import { describe, expect, it } from "vitest";
import { assertPublicHttpsUrl, isPrivateOrSpecialIp, safeFetchJsonBytes } from "../src/safe-fetch.js";
import type { lookup } from "node:dns/promises";

const publicDns = (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof lookup;

describe("safe manifest fetch policy", () => {
  it("rejects private and loopback IPs", () => {
    expect(isPrivateOrSpecialIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrSpecialIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrSpecialIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrSpecialIp("::1")).toBe(true);
    expect(isPrivateOrSpecialIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrSpecialIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrSpecialIp("192.0.2.1")).toBe(true);
    expect(isPrivateOrSpecialIp("198.51.100.1")).toBe(true);
    expect(isPrivateOrSpecialIp("203.0.113.1")).toBe(true);
    expect(isPrivateOrSpecialIp("8.8.8.8")).toBe(false);
  });

  it("requires https and a public host", async () => {
    await expect(assertPublicHttpsUrl("http://example.com/x", publicDns)).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://127.0.0.1/x", publicDns)).rejects.toThrow();
    await expect(assertPublicHttpsUrl("https://example.com/x", publicDns)).resolves.toBeInstanceOf(URL);
  });

  it("revalidates redirect targets", async () => {
    const fetchImpl = async () => new Response(null, {
      status: 302,
      headers: { location: "https://127.0.0.1/secret" }
    });
    await expect(
      safeFetchJsonBytes("https://example.com/start", fetchImpl as typeof fetch, { dnsLookup: publicDns })
    ).rejects.toThrow("manifest_host_rejected");
  });

  it("rejects spoofed content types", async () => {
    const fetchImpl = async () => new Response("{}", {
      status: 200,
      headers: { "content-type": "not-application/json" }
    });
    await expect(
      safeFetchJsonBytes("https://example.com/manifest", fetchImpl as typeof fetch, { dnsLookup: publicDns })
    ).rejects.toThrow("manifest_content_type_rejected");
  });

  it("handles multiple public redirects before a final JSON response", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) return new Response(null, { status: 302, headers: { location: "https://example.com/two" } });
      if (calls === 2) return new Response(null, { status: 307, headers: { location: "https://example.com/final" } });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };
    const result = await safeFetchJsonBytes("https://example.com/start", fetchImpl as typeof fetch, { dnsLookup: publicDns });
    expect(result.finalUrl).toBe("https://example.com/final");
  });

  it("enforces the manifest byte limit", async () => {
    const fetchImpl = async () => new Response("x".repeat(20), {
      status: 200,
      headers: { "content-type": "application/json", "content-length": "20" }
    });
    await expect(
      safeFetchJsonBytes("https://example.com/manifest", fetchImpl as typeof fetch, {
        dnsLookup: publicDns,
        maxBytes: 10
      })
    ).rejects.toThrow("manifest_too_large");
  });
});
