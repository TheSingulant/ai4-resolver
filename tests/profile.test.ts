import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getAddress } from "ethers";
import { fetchRegistrationDocument } from "../src/erc8004.js";
import { normalizeProfile } from "../src/normalize.js";
import { resolveAgent } from "../src/resolve.js";
import type { ChainIdentityRead, UnsResolution } from "../src/types.js";
import { parseProfileApiBody, parseResolutionApiBody, unsNamehash, PROBE_KEYS, parseGetDataResult } from "../src/uns.js";
import { registration, resolveSimulated } from "./helpers.js";
import profileBody from "./fixtures/architect.profile.json" with { type: "json" };

const NAMEHASH = "0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d";
const TOKEN_ID = "46427832994181145972974667562215467394271885446632259415522390644153315304605";
const LIVE_OWNER = "0xa3ac252805dbc452c232dfb2b5eef7f3f274501d";

describe("namehash and recorded .ai4 resolution", () => {
  it("matches the observed architect.ai4 token id", () => {
    expect(unsNamehash("architect.ai4")).toEqual({ hex: NAMEHASH, decimal: TOKEN_ID });
  });

  it("builds a name_only profile from a recorded profile API body", async () => {
    const uns = parseProfileApiBody("architect.ai4", profileBody);
    expect(uns.owner).toBe(getAddress(LIVE_OWNER));
    expect(uns.records).toEqual({ "ipfs.html.value": "QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S" });
    expect(JSON.stringify(uns)).not.toContain("crypto.ETH.address");
    const profile = await resolveAgent("architect.ai4", { unsReader: async () => uns });
    expect(profile.simulation).toBeNull();
    expect(profile.status.overall).toBe("name_only");
    expect(profile.identity.status).toBe("unavailable");
    expect(profile.identity.standard).toBe("none");
    expect(profile.binding.status).toBe("unavailable");
    expect(profile.wallets.status).toBe("unavailable");
    expect(profile.wallets.payment).toEqual([]);
    expect(profile.identity.agent_wallet.address).toBeNull();
    expect(profile.services.catalog_authority).toBe("none");
    expect(profile.services.web.endpoint).toBe("ipfs://QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S");
    expect(profile.services.mcp.endpoint).toBeNull();
    expect(profile.services.a2a.endpoint).toBeNull();
    expect(profile.trust.proof.endpoint).toBeNull();
    expect(profile.trust.proof_manifest.domain_binding).toMatchObject({
      rule: "ai4-proof-domain-v0.1",
      name: "architect.ai4",
      namehash: NAMEHASH,
    });

    expect(profile.authority.policy).toBeNull();
    expect(profile.trust.supported_trust.values).toEqual([]);
    expect(JSON.stringify(profile)).not.toContain("example.com");
    expect(JSON.stringify(profile)).not.toContain(LIVE_OWNER.toLowerCase());
  });

  it("does not treat a resolution API owner as a payment address", () => {
    const uns = parseResolutionApiBody("architect.ai4", {
      meta: {
        owner: "0xa3ac252805dbc452c232dfb2b5eef7f3f274501d",
        resolver: "0xa9a6a3626993d487d2dbda3173cf58ca1a9d9e9f",
        networkId: 137,
        type: "UNS",
        tokenId: TOKEN_ID,
        namehash: NAMEHASH,
      },
      records: { "ipfs.html.value": "QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S" },
    });
    expect(uns.source).toBe("resolution_api");
    expect(uns.records["crypto.ETH.address"]).toBeUndefined();
  });

  it("zips ProxyReader getData values and drops empty keys", () => {
    const values = PROBE_KEYS.map((key) => (key === "ipfs.html.value" ? "QmAbc" : ""));
    const parsed = parseGetDataResult(
      "architect.ai4",
      PROBE_KEYS,
      "0xa9a6a3626993d487d2dbda3173cf58ca1a9d9e9f",
      "0xa3ac252805dbc452c232dfb2b5eef7f3f274501d",
      values,
      "public:https://polygon-rpc.com",
    );
    expect(parsed.found).toBe(true);
    expect(parsed.records).toEqual({ "ipfs.html.value": "QmAbc" });
    expect(parsed.tokenId).toBe(TOKEN_ID);
    expect(() => parseGetDataResult("architect.ai4", ["a"], "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000001", [], "x")).toThrow(/values/);
  });
});

describe("simulated linked profile", () => {
  it("is deterministic and links payment, identity, and services without mixing wallets", async () => {
    const first = await resolveSimulated();
    const second = await resolveSimulated();
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.simulation?.label).toBe("SIMULATED / NOT ON-CHAIN");
    expect(first.status.overall).toBe("complete");
    expect(first.binding.status).toBe("verified");
    expect(first.binding.owners_checksum_equal).toBe(true);
    expect(first.identity.status).toBe("verified");
    expect(first.identity.caip19).toBe("eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7");
    expect(first.services.catalog_authority).toBe("erc8004");
    expect(first.services.mcp).toMatchObject({
      endpoint: "https://mcp.architect.ai4.example/mcp",
      version: "2025-06-18",
      source: "both",
      status: "resolved",
      a2a_agent_card_url: null,
    });
    expect(first.services.a2a).toMatchObject({
      endpoint: "https://agent.architect.ai4.example/.well-known/agent-card.json",
      a2a_agent_card_url: "https://agent.architect.ai4.example/.well-known/agent-card.json",
      a2a_agent_card_derived: false,
      source: "both",
    });
    expect(first.services.web.endpoint).toBe("https://architect.ai4.example/");
    expect(first.services.web.notes.join(" ")).toMatch(/IPFS website hash/);
    expect(first.services.other.map((service) => service.name)).toEqual(["ENS"]);
    expect(first.trust.proof.endpoint).toBe("https://proof.architect.ai4.example/status");
    expect(first.trust.supported_trust).toMatchObject({ values: ["reputation"], status: "declared" });
    expect(first.authority).toMatchObject({
      policy: "https://authority.architect.ai4.example/policy",
      status: "declared",
    });
    expect(first.identity.agent_wallet.address).toBe("0x3333333333333333333333333333333333333333");
    expect(first.wallets.payment.map((payment) => payment.record_key)).toEqual([
      "crypto.ETH.address",
      "crypto.SOL.address",
      "crypto.USDC.version.ERC20.address",
      "token.EVM.ETH.address",
    ]);
    expect(first.wallets.payment.map((payment) => payment.address)).not.toContain(first.identity.agent_wallet.address);
    expect(first.wallets.status).toBe("resolved");
    const sol = first.wallets.payment.find((payment) => payment.record_key === "crypto.SOL.address");
    expect(sol).toMatchObject({ ticker: "SOL", family: "crypto", address: "SimulatedSolanaAddress111111111111111111111" });
    const usdc = first.wallets.payment.find((payment) => payment.record_key === "crypto.USDC.version.ERC20.address");
    expect(usdc).toMatchObject({ ticker: "USDC", version: "ERC20" });
  });

  it("does not mark verified when owners differ, even if both objects exist", async () => {
    const profile = await resolveSimulated((fixture) => {
      if (fixture.erc8004 && !("error" in fixture.erc8004)) {
        fixture.erc8004.owner = "0x4444444444444444444444444444444444444444";
      }
    });
    expect(profile.binding.status).toBe("unverified");
    expect(profile.binding.owners_checksum_equal).toBe(false);
    expect(profile.identity.status).toBe("unverified");
    expect(profile.services.mcp.endpoint).toBe("https://mcp.architect.ai4.example/mcp");
    expect(profile.status.overall).toBe("partial");
    expect(profile.services.other.map((service) => service.endpoint)).toContain("architect.ai4");
  });

  it("conflict when registrations[] does not bind, and does not keep that file's services", async () => {
    const profile = await resolveSimulated((fixture) => {
      if (fixture.erc8004 && !("error" in fixture.erc8004)) {
        const document = fixture.erc8004.registration as { registrations: Array<{ agentId: number }> };
        document.registrations[0].agentId = 8;
      }
    });
    expect(profile.binding.status).toBe("conflict");
    expect(profile.identity.status).toBe("conflict");
    expect(profile.services.mcp.endpoint).toBe("https://mcp.architect.ai4.example/mcp");
    expect(profile.services.mcp.source).toBe("unstoppable.record");
    expect(profile.services.mcp.status).toBe("declared");
    expect(profile.services.other).toEqual([]);
    expect(profile.trust.supported_trust.values).toEqual([]);
    expect(profile.status.overall).not.toBe("complete");
  });

  it("conflict when the registration fetch fails", async () => {
    const profile = await resolveSimulated((fixture) => {
      fixture.erc8004 = { error: "simulated registration fetch failure" };
    });
    expect(profile.binding.status).toBe("conflict");
    expect(profile.identity.agent_uri).toBeNull();
    expect(profile.services.mcp.status).toBe("declared");
  });

  it("surfaces mirror drift and does not invent an MCP well-known URL", async () => {
    const profile = await resolveSimulated((fixture) => {
      fixture.uns.records["agent.endpoint.mcp"] = "https://other.example/mcp";
      fixture.uns.records["agent-endpoint[mcp]"] = "https://third.example/mcp";
      fixture.uns.records["agent.endpoint.a2a"] = "https://agent.architect.ai4.example/";
    });
    expect(profile.services.mcp.status).toBe("conflict");
    expect(profile.services.mcp.endpoint).toBe("https://mcp.architect.ai4.example/mcp");
    expect(profile.services.mcp.source).toBe("erc8004.services");
    expect(JSON.stringify(profile.services.mcp)).not.toContain("/.well-known/");
    expect(profile.services.a2a.endpoint).toBe(
      "https://agent.architect.ai4.example/.well-known/agent-card.json",
    );
    expect(profile.services.a2a.status).toBe("conflict");
    expect(profile.services.a2a.drift).toEqual({
      erc8004: "https://agent.architect.ai4.example/.well-known/agent-card.json",
      unstoppable: "https://agent.architect.ai4.example/",
    });
    expect(profile.services.a2a.a2a_agent_card_derived).toBe(false);
  });

  it("derives an A2A card URL only from a host root and leaves the stored endpoint", async () => {
    const profile = await resolveSimulated((fixture) => {
      const endpoint = "https://agent.architect.ai4.example/";
      fixture.uns.records["agent.endpoint.a2a"] = endpoint;
      if (fixture.erc8004 && !("error" in fixture.erc8004)) {
        const document = fixture.erc8004.registration as {
          services: Array<{ name: string; endpoint: string }>;
        };
        const a2a = document.services.find((service) => service.name === "A2A");
        if (a2a) a2a.endpoint = endpoint;
      }
    });
    expect(profile.services.a2a.endpoint).toBe("https://agent.architect.ai4.example/");
    expect(profile.services.a2a.a2a_agent_card_url).toBe(
      "https://agent.architect.ai4.example/.well-known/agent-card.json",
    );
    expect(profile.services.a2a.a2a_agent_card_derived).toBe(true);
    expect(profile.services.mcp.a2a_agent_card_url).toBeNull();
  });

  it("flags disagreeing ETH payment rails and still separates agent_wallet", async () => {
    const profile = await resolveSimulated((fixture) => {
      fixture.uns.records["token.EVM.ETH.address"] = "0x6666666666666666666666666666666666666666";
      if (fixture.erc8004 && !("error" in fixture.erc8004)) fixture.erc8004.agent_wallet = null;
    });
    expect(profile.wallets.status).toBe("conflict");
    expect(profile.identity.agent_wallet.status).toBe("unavailable");
    expect(profile.wallets.payment.map((payment) => payment.address)).not.toContain(
      "0x3333333333333333333333333333333333333333",
    );
  });

  it("refuses to attach erc8004 data when the name has no pointer", async () => {
    await expect(
      resolveSimulated((fixture) => {
        delete fixture.uns.records["agent.erc8004"];
      }),
    ).rejects.toThrow(/no usable pointer/);
  });
});

describe("non-fixture assembly", () => {
  it("uses the same binding rule for injected readers and does not fabricate a wallet", async () => {
    const uns: UnsResolution = {
      name: "architect.ai4",
      tokenId: TOKEN_ID,
      namehash: NAMEHASH,
      owner: "0x1111111111111111111111111111111111111111",
      resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
      records: {
        "agent.erc8004": "eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7",
        "crypto.ETH.address": "0x2222222222222222222222222222222222222222",
      },
      source: "proxy_reader",
      rpcSource: "public:https://polygon-rpc.com",
      found: true,
      notes: [],
    };
    const chain: ChainIdentityRead = {
      agentUri: "data:application/json,{}",
      nftOwner: "0x1111111111111111111111111111111111111111",
      agentWallet: null,
      registration: registration({ supportedTrust: ["tee-attestation"] }),
      notes: [],
      error: null,
    };
    const profile = await resolveAgent("Architect.AI4", {
      unsReader: async () => uns,
      identityReader: async () => chain,
    });
    expect(profile.name).toBe("architect.ai4");
    expect(profile.simulation).toBeNull();
    expect(profile.binding.status).toBe("verified");
    expect(profile.identity.agent_wallet.address).toBeNull();
    expect(profile.wallets.payment).toHaveLength(1);
    expect(profile.trust.supported_trust.values).toEqual(["tee-attestation"]);
    const again = normalizeProfile({
      uns,
      identity: {
        standard: "none",
        status: "unavailable",
        pointer: null,
        pointerKeys: [],
        agentUri: null,
        nftOwner: null,
        agentWallet: null,
        agentWalletNotes: [],
        registration: null,
        supportedTrust: null,
        bindingStatus: "unavailable",
        ownersChecksumEqual: null,
        notes: ["No agent.erc8004 pointer on this name. Binding is not applicable."],
      },
      simulation: false,
    });
    expect(again.identity.caip19).toBeNull();
    expect(again.services.mcp.status).toBe("unavailable");
  });
});

describe("registration fetch", () => {
  it("parses a data URI and rejects non-https agent URIs", async () => {
    const document = registration();
    const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(document)).toString("base64")}`;
    await expect(fetchRegistrationDocument(uri)).resolves.toMatchObject({ type: registration().type });
    await expect(fetchRegistrationDocument("http://example.com/agent.json")).rejects.toThrow(/scheme/);
    await expect(fetchRegistrationDocument("file:///tmp/agent.json")).rejects.toThrow(/scheme/);
  });

  it("fail closed when the https body is not JSON or a redirect leaves https", async () => {
    const publicDns = (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof import("node:dns/promises").lookup;
    const notJson = (async () =>
      new Response("not json at all", { status: 200, headers: { "content-type": "text/plain" } })) as typeof fetch;
    await expect(
      fetchRegistrationDocument("https://architect.ai4.example/registration.json", { fetchImpl: notJson, dnsLookup: publicDns }),
    ).rejects.toThrow(/not JSON/);
    const downgraded = (async () =>
      new Response(null, { status: 302, headers: { location: "http://architect.ai4.example/registration.json" } })) as typeof fetch;
    await expect(
      fetchRegistrationDocument("https://architect.ai4.example/registration.json", { fetchImpl: downgraded, dnsLookup: publicDns }),
    ).rejects.toThrow("registration_url_rejected");
  });
});

describe("schema file", () => {
  it("requires the profile sections", async () => {
    const schema = JSON.parse(await readFile(new URL("../src/schema.json", import.meta.url), "utf8")) as {
      required: string[];
    };
    expect(schema.required).toEqual([
      "schema_version",
      "name",
      "simulation",
      "resolution",
      "identity",
      "binding",
      "wallets",
      "services",
      "trust",
      "authority",
      "status",
    ]);
  });
});
