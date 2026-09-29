import { describe, expect, it } from "vitest";
import { resolveAgent } from "../src/resolve.js";

const live = process.env.AI4_LIVE === "1";

describe.skipIf(!live)("live architect.ai4", () => {
  it("returns an honest name_only profile", async () => {
    const profile = await resolveAgent("architect.ai4", {
      rpcUrl: process.env.POLYGON_RPC_URL ?? null,
    });
    expect(profile.simulation).toBeNull();
    expect(profile.resolution.status).toBe("resolved");
    expect(profile.resolution.chain).toBe("eip155:137");
    expect(profile.resolution.owner_status).toBe("resolved");
    expect(profile.identity.status).toBe("unavailable");
    expect(profile.binding.status).toBe("unavailable");
    expect(profile.wallets.status).toBe("unavailable");
    expect(profile.wallets.payment).toEqual([]);
    expect(profile.status.overall).toBe("name_only");
    expect(profile.resolution.records["agent.erc8004"]).toBeUndefined();
    expect(profile.resolution.records["crypto.ETH.address"]).toBeUndefined();
    expect(profile.services.mcp.endpoint).toBeNull();
  });
});
