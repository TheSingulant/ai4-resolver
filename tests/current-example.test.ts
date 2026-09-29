import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getAddress } from "ethers";

const LIVE_OWNER = "0xa3ac252805dbc452c232dfb2b5eef7f3f274501d";
const IPFS = "QmWveYZZ2rmFJufYJ2kE7eqyXvTnHuDuLxsENhN7NHjp6S";

describe("committed live snapshot", () => {
  it("matches the honest name_only architect.ai4 profile", async () => {
    const profile = JSON.parse(
      await readFile(new URL("../examples/architect.ai4.current.json", import.meta.url), "utf8"),
    ) as {
      name: string;
      simulation: null;
      resolution: {
        source: string;
        rpc_source: string;
        owner: string;
        namehash: string;
        records: Record<string, string>;
        status: string;
      };
      identity: { status: string; caip19: null; agent_wallet: { address: null } };
      binding: { status: string };
      wallets: { status: string; payment: unknown[] };
      services: { catalog_authority: string; web: { endpoint: string; status: string } };
      status: { overall: string };
    };
    expect(profile.name).toBe("architect.ai4");
    expect(profile.simulation).toBeNull();
    expect(profile.resolution.status).toBe("resolved");
    expect(profile.resolution.source).toBe("proxy_reader");
    expect(profile.resolution.rpc_source.startsWith("public:")).toBe(true);
    expect(profile.resolution.rpc_source).not.toMatch(/key|secret|token/i);
    expect(profile.resolution.owner).toBe(getAddress(LIVE_OWNER));
    expect(profile.resolution.namehash).toBe("0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d");
    expect(profile.resolution.records).toEqual({ "ipfs.html.value": IPFS });
    expect(profile.identity.status).toBe("unavailable");
    expect(profile.identity.caip19).toBeNull();
    expect(profile.identity.agent_wallet.address).toBeNull();
    expect(profile.binding.status).toBe("unavailable");
    expect(profile.wallets.status).toBe("unavailable");
    expect(profile.wallets.payment).toEqual([]);
    expect(profile.status.overall).toBe("name_only");
    expect(profile.services.catalog_authority).toBe("none");
    expect(profile.services.web.endpoint).toBe(`ipfs://${IPFS}`);
    expect(profile.services.web.status).toBe("resolved");
  });
});
