import { describe, expect, it } from "vitest";
import { interpretHttp, renderLive } from "../verify/app.js";
import type { LiveLookup } from "../verify/app.js";
import { enrichVerifierBody, type IdentityDisplay } from "../verify/enrich.js";

const OWNER = "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D";
const OTHER = "0x1111111111111111111111111111111111111111";
const NAMEHASH = "0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d";

function protocol(overrides: Record<string, unknown> = {}) {
  return {
    ok: false,
    name: "architect.ai4",
    proof_manifest: {
      status: "unavailable",
      uri: null,
      final_url: null,
      declared_sha256: null,
      computed_sha256: null,
      schema_version: null,
      subject_name: null,
    },
    domain_binding: {
      status: "unavailable",
      namehash: NAMEHASH,
      owner: OWNER,
    },
    identity_binding: "unavailable",
    notes: ["verifier note"],
    ...overrides,
  };
}

function lookup(overrides: Partial<LiveLookup> = {}): LiveLookup {
  return {
    context: "live",
    name: "architect.ai4",
    found: true,
    proofRead: "ok",
    proofRecords: {
      "ai4.proof": "https://example.com/should-not-become-the-proof",
      "ai4.proof.sha256": "ab".repeat(32),
    },
    identity: {
      normalizedName: "architect.ai4",
      chain: "eip155:137 (Polygon)",
      registry: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
      tokenId: "46427832994181145972974667562215467394271885446632259415522390644153315304605",
      namehash: NAMEHASH,
      owner: OWNER.toLowerCase(),
      resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    },
    identityBinding: "unavailable",
    notes: ["lookup note"],
    ...overrides,
  };
}

function displayOf(body: unknown): IdentityDisplay {
  return (body as { identity_display: IdentityDisplay }).identity_display;
}

describe("identity enrichment", () => {
  it("keeps the verifier proof status and restores identity fields", () => {
    const source = protocol();
    const enriched = enrichVerifierBody(source, lookup(), false) as ReturnType<typeof protocol> & {
      identity_display: IdentityDisplay;
    };
    expect(enriched.proof_manifest.status).toBe("unavailable");
    expect(enriched.proof_manifest.uri).toBeNull();
    expect(JSON.stringify(enriched.proof_manifest)).not.toContain("should-not-become-the-proof");
    const display = displayOf(enriched);
    expect(display.failed).toBe(false);
    expect(display.chain).toBe("eip155:137 (Polygon)");
    expect(display.registry).toBe("0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f");
    expect(display.tokenId).toBe("46427832994181145972974667562215467394271885446632259415522390644153315304605");
    expect(display.namehash).toBe(NAMEHASH);
    expect(display.owner).toBe(OWNER);
    expect(display.resolver).toBe("0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f");
    expect(display.ownerDisagreement).toBe(false);
    expect(display.namehashDisagreement).toBe(false);
    const outcome = interpretHttp(422, enriched);
    expect(outcome.kind).toBe("live");
    if (outcome.kind !== "live") return;
    expect(outcome.view.finalStatus).toBe("unavailable");
    const html = renderLive(outcome.view);
    expect(html).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
    expect(html).toContain("Protocol status: unavailable");
    expect(html).toContain("eip155:137 (Polygon)");
    expect(html).toContain(display.tokenId ?? "");
    expect(html).not.toContain('data-headline="VERIFIED"');
  });

  it("does not let lookup identity binding change proof status", () => {
    const enriched = enrichVerifierBody(
      protocol(),
      lookup({ identityBinding: "verified" }),
      false,
    );
    const outcome = interpretHttp(422, enriched);
    expect(outcome.kind).toBe("live");
    if (outcome.kind !== "live") return;
    expect(outcome.view.finalStatus).toBe("unavailable");
    expect(outcome.view.identityBinding).toBe("unavailable");
    expect(renderLive(outcome.view)).toContain("ERC-8004 identity binding values disagree");
    expect(renderLive(outcome.view)).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
  });

  it("keeps a verifier result when identity lookup fails", () => {
    const enriched = enrichVerifierBody(protocol(), null, true);
    const display = displayOf(enriched);
    expect(display.failed).toBe(true);
    expect(display.chain).toBeNull();
    expect(enriched).toMatchObject({ proof_manifest: { status: "unavailable" } });
    const outcome = interpretHttp(422, enriched);
    expect(outcome.kind).toBe("live");
    if (outcome.kind !== "live") return;
    expect(outcome.view.finalStatus).toBe("unavailable");
    expect(outcome.view.identity.chain).toBe("unavailable");
    expect(outcome.view.identity.owner).toBe(OWNER);
    expect(outcome.view.identity.namehash).toBe(NAMEHASH);
    expect(renderLive(outcome.view)).toContain("Identity lookup failed. Proof status is unchanged.");
    expect(renderLive(outcome.view)).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
  });

  it("surfaces owner and namehash disagreements", () => {
    const source = protocol();
    const enriched = enrichVerifierBody(
      source,
      lookup({
        identity: {
          normalizedName: "architect.ai4",
          chain: "eip155:137 (Polygon)",
          registry: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
          tokenId: "1",
          namehash: "0x" + "ab".repeat(32),
          owner: OTHER,
          resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
        },
      }),
      false,
    );
    const display = displayOf(enriched);
    expect(display.ownerDisagreement).toBe(true);
    expect(display.namehashDisagreement).toBe(true);
    expect(display.owner).toBeNull();
    expect(display.namehash).toBeNull();
    expect(display.warnings.join(" ")).toContain(OWNER);
    expect(display.warnings.join(" ")).toContain(OTHER);
    expect((enriched as { proof_manifest: { status: string } }).proof_manifest.status).toBe("unavailable");
    const outcome = interpretHttp(422, enriched);
    expect(outcome.kind).toBe("live");
    if (outcome.kind !== "live") return;
    expect(outcome.view.finalStatus).toBe("unavailable");
    expect(outcome.view.identity.owner).toBe("disagreement");
    expect(outcome.view.identity.namehash).toBe("disagreement");
    const html = renderLive(outcome.view);
    expect(html).toContain("Owner values disagree");
    expect(html).toContain("Namehash values disagree");
    expect(html).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
  });

  it("leaves a simulated fixture envelope on the live path rejected", () => {
    const fixture = {
      context: "fixture",
      label: "SIMULATED / NOT ON-CHAIN",
      protocol: protocol({ proof_manifest: { status: "verified", uri: null, final_url: null, declared_sha256: null, computed_sha256: null, schema_version: null, subject_name: null } }),
    };
    expect(enrichVerifierBody(fixture, lookup(), false)).toBe(fixture);
    expect(interpretHttp(200, fixture).kind).toBe("rejected");
  });
});
