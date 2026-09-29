import { readFile } from "node:fs/promises";
import { parseFixture, resolveAgent } from "../src/resolve.js";
import type { AgentProfile, SimulatedFixture } from "../src/types.js";

export async function loadSimulated(): Promise<SimulatedFixture> {
  const raw: unknown = JSON.parse(
    await readFile(new URL("../examples/architect.ai4.simulated-linked.json", import.meta.url), "utf8"),
  );
  return parseFixture(raw);
}

export async function resolveSimulated(mutate?: (fixture: SimulatedFixture) => void): Promise<AgentProfile> {
  const fixture = await loadSimulated();
  mutate?.(fixture);
  return resolveAgent(fixture.name, { fixture });
}

export const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export function registration(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: REGISTRATION_TYPE,
    name: "architect.ai4 simulated",
    services: [
      { name: "MCP", endpoint: "https://mcp.architect.ai4.example/mcp", version: "2025-06-18" },
      {
        name: "A2A",
        endpoint: "https://agent.architect.ai4.example/.well-known/agent-card.json",
        version: "1.0.0",
      },
      { name: "web", endpoint: "https://architect.ai4.example/" },
    ],
    registrations: [
      { agentId: 7, agentRegistry: "eip155:137:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" },
    ],
    ...overrides,
  };
}
