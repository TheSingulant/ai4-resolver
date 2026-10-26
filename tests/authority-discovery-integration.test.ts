import { describe, expect, it } from "vitest";
import { resolveAgent } from "../src/resolve.js";
import { authorityDiscovery } from "../src/authority-discovery.js";
import type { SimulatedFixture } from "../src/types.js";

const owner = "0x1111111111111111111111111111111111111111";
const resolver = "0x2222222222222222222222222222222222222222";

function fixture(records: Record<string, string>): SimulatedFixture {
  return {
    label: "SIMULATED / NOT ON-CHAIN",
    name: "alpha.ai4",
    uns: { owner, resolver, records },
  };
}

describe("resolver to authority discovery integration (offline fixture)", () => {
  it("preserves published service declarations without granting authority", async () => {
    const resolved = await resolveAgent("alpha.ai4", {
      fixture: fixture({
        "agent.endpoint.mcp": "https://example.org/mcp",
        "agent.endpoint.authority": "https://example.org/policy",
      }),
    });
    const view = authorityDiscovery(resolved);
    expect(resolved.services.mcp.endpoint).toBe("https://example.org/mcp");
    expect(resolved.authority.policy).toBe("https://example.org/policy");
    expect(view.identity.owner_binding_verified).toBe(false);
    expect(view.capabilities.mcp.endpoint).toBeNull();
    expect(view.capabilities.authority.endpoint).toBeNull();
    expect(view.trusted_principal).toBeNull();
    expect(view.delegated_permissions).toBeNull();
    expect(view.execution_authorized).toBe(false);
  });

  it("does not invent an MCP or authority endpoint for a name-only fixture", async () => {
    const resolved = await resolveAgent("alpha.ai4", { fixture: fixture({}) });
    const view = authorityDiscovery(resolved);
    expect(view.capabilities.mcp.endpoint).toBeNull();
    expect(view.capabilities.authority.endpoint).toBeNull();
    expect(view.eligible_for_authority_evaluation).toBe(false);
  });
});
