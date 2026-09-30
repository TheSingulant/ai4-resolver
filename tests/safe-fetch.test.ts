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
