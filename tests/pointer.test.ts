import { describe, expect, it } from "vitest";
import { formatPointer, parseAgentPointer, validateRegistration } from "../src/erc8004.js";
import { registration } from "./helpers.js";

const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const CAIP19 = `eip155:137/erc721:${REGISTRY}/7`;

describe("agent.erc8004 pointer", () => {
  it("is absent when no identity keys are set", () => {
    expect(parseAgentPointer({ "ipfs.html.value": "QmTest" })).toEqual({ ok: false, reason: "absent" });
  });

  it("parses the canonical CAIP-19 record", () => {
    const parsed = parseAgentPointer({ "agent.erc8004": CAIP19 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pointer.agentId).toBe("7");
    expect(parsed.pointer.chainId).toBe("137");
    expect(parsed.pointer.registry).toBe(REGISTRY);
    expect(parsed.pointer.agentRegistry).toBe(`eip155:137:${REGISTRY}`);
    expect(parsed.pointer.caip19).toBe(CAIP19);
    expect(parsed.pointer.sourceKeys).toEqual(["agent.erc8004"]);
  });

  it("parses the registry + id alias and a CAIP-10 agentRegistry alias", () => {
    const split = parseAgentPointer({
      "agent.erc8004.registry": `eip155:137:${REGISTRY}`,
      "agent.erc8004.id": "7",
    });
    const alt = parseAgentPointer({
      agentRegistry: `eip155:8453:${REGISTRY.toLowerCase()}`,
      agentId: "7",
    });
    expect(split.ok && alt.ok).toBe(true);
    if (!split.ok || !alt.ok) return;
    expect(split.pointer.caip19).toBe(CAIP19);
    expect(split.pointer.notes.join(" ")).toMatch(/canonical Phase 2B key/);
    expect(alt.pointer.chainId).toBe("8453");
    expect(alt.pointer.registry).toBe(REGISTRY);
  });

  it("accepts agreeing forms and rejects contradictions without coercing", () => {
    const agreed = parseAgentPointer({
      "agent.erc8004": CAIP19,
      "agent.erc8004.registry": `eip155:137:${REGISTRY}`,
      "agent.erc8004.id": "7",
    });
    expect(agreed.ok).toBe(true);

    const conflict = parseAgentPointer({
      "agent.erc8004": CAIP19,
      "agent.erc8004.registry": `eip155:1:${REGISTRY}`,
      "agent.erc8004.id": "7",
    });
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.reason).toBe("conflict");

    const half = parseAgentPointer({ "agent.erc8004.registry": `eip155:137:${REGISTRY}` });
    expect(half.ok).toBe(false);
    if (half.ok) return;
    expect(half.reason).toBe("malformed");
  });

  it("rejects malformed pointers instead of guessing a chain or id", () => {
    const cases = [
      "not-a-pointer",
      `eip155:137/erc20:${REGISTRY}/7`,
      `eip155:01/erc721:${REGISTRY}/7`,
      `eip155:137/erc721:${REGISTRY}/01`,
      `eip155:137/erc721:0x123/7`,
      `eip155:137:137:${REGISTRY}:7`,
    ];
    for (const value of cases) {
      const parsed = parseAgentPointer({ "agent.erc8004": value });
      expect(parsed.ok, value).toBe(false);
    }
    const bare = parseAgentPointer({
      "agent.erc8004.registry": REGISTRY,
      "agent.erc8004.id": "7",
    });
    expect(bare.ok).toBe(false);
  });

  it("does not let a valid alias override a malformed canonical value", () => {
    const parsed = parseAgentPointer({
      "agent.erc8004": "nope",
      "agent.erc8004.registry": `eip155:137:${REGISTRY}`,
      "agent.erc8004.id": "7",
    });
    expect(parsed.ok).toBe(false);
  });
});

describe("registration binding", () => {
  const pointer = formatPointer("137", REGISTRY, "7");

  it("accepts a matching registrations[] entry and numeric agentId", () => {
    const parsed = validateRegistration(registration(), pointer);
    expect(parsed.registrations).toEqual([{ agentRegistry: `eip155:137:${REGISTRY}`, agentId: "7" }]);
    expect(parsed.services.map((service) => service.name)).toContain("MCP");
  });

  it("accepts a decimal string agentId and the legacy endpoints alias when it matches", () => {
    const services = [{ name: "web", endpoint: "https://architect.ai4.example/" }];
    const parsed = validateRegistration(
      registration({
        services,
        endpoints: services,
        registrations: [{ agentId: "7", agentRegistry: `eip155:137:${REGISTRY.toLowerCase()}` }],
      }),
      pointer,
    );
    expect(parsed.legacyEndpointsField).toBe(true);
    expect(parsed.registrations[0]?.agentId).toBe("7");
  });

  it("fail closed on mismatch, malformed entries, and contradictory ids", () => {
    expect(() =>
      validateRegistration(
        registration({
          registrations: [{ agentId: 8, agentRegistry: `eip155:137:${REGISTRY}` }],
        }),
        pointer,
      ),
    ).toThrow(/does not contain/);

    expect(() =>
      validateRegistration(
        registration({
          registrations: [{ agentId: "7abc", agentRegistry: `eip155:137:${REGISTRY}` }],
        }),
        pointer,
      ),
    ).toThrow(/agentId/);

    expect(() =>
      validateRegistration(
        registration({
          services: [{ name: "web", endpoint: "https://a.example/" }],
          endpoints: [{ name: "web", endpoint: "https://b.example/" }],
        }),
        pointer,
      ),
    ).toThrow(/disagree/);

    expect(() =>
      validateRegistration(
        registration({
          registrations: [
            { agentId: 7, agentRegistry: `eip155:137:${REGISTRY}` },
            { agentId: 9, agentRegistry: `eip155:137:${REGISTRY}` },
          ],
        }),
        pointer,
      ),
    ).toThrow(/two agentIds/);

    expect(() => validateRegistration(registration({ type: "https://example.invalid/other" }), pointer)).toThrow(
      /registration type/,
    );
    expect(() => validateRegistration(registration({ supportedTrust: ["reputation", 1] }), pointer)).toThrow(
      /supportedTrust/,
    );
  });
});
