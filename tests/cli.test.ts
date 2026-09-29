import { describe, expect, it } from "vitest";
import { abbreviateAddress, formatHuman, main, parseArgs } from "../cli.js";
import { resolveSimulated } from "./helpers.js";

describe("cli", () => {
  it("abbreviates owner addresses for humans and keeps them in json", async () => {
    const profile = await resolveSimulated();
    const human = formatHuman(profile);
    expect(human).toContain("SIMULATED / NOT ON-CHAIN");
    expect(human).toContain("NAME");
    expect(human).toContain("IDENTITY");
    expect(human).toContain("PAYMENT ADDRESSES");
    expect(human).toContain("SERVICES");
    expect(human).toContain("TRUST");
    expect(human).toContain("AUTHORITY");
    expect(human).toContain("BINDING STATUS");
    expect(human).toContain("0x1111…1111");
    expect(human).not.toContain("0x1111111111111111111111111111111111111111");
    expect(human).toContain("0x2222222222222222222222222222222222222222");
    expect(human).toContain("0x3333333333333333333333333333333333333333");
    const logs: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      logs.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await main(["architect.ai4", "--fixture", "examples/architect.ai4.simulated-linked.json", "--json"]);
      expect(code).toBe(0);
    } finally {
      process.stdout.write = original;
    }
    const json = JSON.parse(logs.join(""));
    expect(json.simulation.label).toBe("SIMULATED / NOT ON-CHAIN");
    expect(json.resolution.owner).toBe("0x1111111111111111111111111111111111111111");
    expect(json.status.overall).toBe("complete");
  });

  it("parses flags and returns usage for an unknown option", async () => {
    expect(parseArgs(["architect.ai4", "--json"])).toEqual({
      name: "architect.ai4",
      json: true,
      fixture: null,
      help: false,
    });
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(await main(["--nope"])).toBe(2);
    } finally {
      process.stderr.write = original;
    }
  });

  it("abbreviates a live-shaped owner", () => {
    expect(abbreviateAddress("0xa3ac252805dbc452c232dfb2b5eef7f3f274501d")).toBe("0xa3ac…501d");
  });
});
