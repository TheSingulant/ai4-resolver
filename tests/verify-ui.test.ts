import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DOMAIN_ACTIVATION_PENDING,
  classifyName,
  interpretHttp,
  paint,
  presentFixture,
  presentLive,
  renderFixture,
  renderLive,
  type DisplayFixture,
  type LiveLookup,
} from "../verify/app.js";
import { lookupName } from "../verify/lookup.js";
import { dispatch } from "../verify/server.js";

const PRODUCTION_URL = "https://www.thesingulant.ai/proof/manifests/architect-ai4.json";
const PRODUCTION_SHA = "0d8e6572588523f262ed45598e72835f791922d9d18df0705702185a616c6fae";

function loadFixture(name: string): DisplayFixture {
  const raw = readFileSync(new URL(`../verify/fixtures/${name}`, import.meta.url), "utf8");
  return JSON.parse(raw) as DisplayFixture;
}

function absentArchitect(): LiveLookup {
  return {
    context: "live",
    verifierConnected: false,
    name: "architect.ai4",
    found: true,
    proofRead: "ok",
    proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
    identity: {
      normalizedName: "architect.ai4",
      chain: "eip155:137 (Polygon)",
      registry: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
      tokenId: "1",
      namehash: "0x66a538e50d11aeaf95cff1ce057b7aa2255290266f4073576beb08450239249d",
      owner: "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D",
      resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    },
    identityBinding: "unavailable",
    notes: ["synthetic absence"],
  };
}

describe("AI4 Verify surface", () => {
  it("architect.ai4 live with no proof records shows DOMAIN ACTIVATION PENDING", async () => {
    const lookup = await lookupName("architect.ai4", {
      rpcUrl: process.env.POLYGON_RPC_URL ?? null,
    });
    expect(lookup.found).toBe(true);
    expect(lookup.proofRead).toBe("ok");
    expect(lookup.proofRecords["ai4.proof"]).toBeNull();
    expect(lookup.proofRecords["ai4.proof.sha256"]).toBeNull();
    expect(lookup.identity?.normalizedName).toBe("architect.ai4");
    expect(lookup.identity?.chain).toBe("eip155:137 (Polygon)");
    expect(lookup.identity?.owner).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(lookup.identity?.registry).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(lookup.identity?.resolver).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(lookup.identity?.namehash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(lookup.identityBinding).toBe("unavailable");

    const view = presentLive(lookup);
    expect(view.context).toBe("live");
    expect(view.finalStatus).toBe("unavailable");
    expect(view.uiCopy).toBe(DOMAIN_ACTIVATION_PENDING);
    expect(view.verifierConnected).toBe(false);
    expect(view.productionUrl).toBeNull();
    expect(view.productionSha256).toBeNull();

    const html = renderLive(view);
    expect(html).toContain("DOMAIN ACTIVATION PENDING");
    expect(html).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
    expect(html).toContain("Protocol status: unavailable");
    expect(html).not.toContain('data-headline="VERIFIED"');
    expect(html).not.toContain("Protocol status: verified");
    expect(html).not.toContain("SIMULATED / NOT ON-CHAIN");
    expect(html).not.toContain(PRODUCTION_URL);
    expect(html).not.toContain(PRODUCTION_SHA);
    expect(html).toContain("ERC-8004 binding status: unavailable");
    expect(html).toContain(lookup.identity?.owner ?? "");

    const http = await dispatch("GET", "/api/verify/architect.ai4");
    expect(http.status).toBe(422);
    const body = http.body as { status?: string; uiCopy?: string | null; context?: string };
    expect(body.status).toBe("unavailable");
    expect(body.uiCopy).toBe(DOMAIN_ACTIVATION_PENDING);
    const outcome = interpretHttp(http.status, http.body);
    expect(outcome.kind).toBe("live");
    if (outcome.kind !== "live") return;
    expect(outcome.view.finalStatus).toBe("unavailable");
    expect(outcome.view.uiCopy).toBe(DOMAIN_ACTIVATION_PENDING);
  }, 60_000);

  it("valid simulated architect.ai4 fixture stays SIMULATED and does not verify the live result", () => {
    const fixture = loadFixture("architect.prepared.json");
    const simulated = presentFixture(fixture);
    const live = presentLive(absentArchitect());
    expect(simulated.simulationLabel).toBe("SIMULATED / NOT ON-CHAIN");
    expect(simulated.panelLabel).toBe("PREPARED MANIFEST");
    expect(simulated.finalStatus).toBe("verified");
    expect(simulated.productionUrl).toBe(PRODUCTION_URL);
    expect(simulated.productionSha256).toBe(PRODUCTION_SHA);
    expect(live.finalStatus).toBe("unavailable");
    expect(live.uiCopy).toBe(DOMAIN_ACTIVATION_PENDING);
    expect(() => presentLive(fixture as never)).toThrow(/Simulated fixture/);

    const liveEl = { innerHTML: "" };
    const fixtureEl = { innerHTML: "" };
    paint(liveEl, fixtureEl, live, simulated);
    expect(liveEl.innerHTML).toContain('data-context="live"');
    expect(liveEl.innerHTML).toContain('data-headline="DOMAIN ACTIVATION PENDING"');
    expect(liveEl.innerHTML).toContain("Protocol status: unavailable");
    expect(liveEl.innerHTML).not.toContain('data-headline="VERIFIED"');
    expect(liveEl.innerHTML).not.toContain("SIMULATED / NOT ON-CHAIN");
    expect(liveEl.innerHTML).not.toContain(PRODUCTION_URL);
    expect(fixtureEl.innerHTML).toContain('data-context="fixture"');
    expect(fixtureEl.innerHTML).toContain("PREPARED MANIFEST");
    expect(fixtureEl.innerHTML).toContain("SIMULATED / NOT ON-CHAIN");
    expect(fixtureEl.innerHTML).toContain('data-headline="VERIFIED"');
    expect(fixtureEl.innerHTML).toContain("Protocol status: verified");
    expect(fixtureEl.innerHTML).toContain(PRODUCTION_URL);
    expect(fixtureEl.innerHTML).toContain(PRODUCTION_SHA);
    expect(fixtureEl.innerHTML).toContain("production URL was not in this repo");
  });

  it("invalid .ai4 input is an input error", async () => {
    for (const sample of ["", "architect", "foo.eth", "-bad.ai4", "has space.ai4", "a..ai4"]) {
      const classified = classifyName(sample);
      expect(classified.ok).toBe(false);
      if (!classified.ok) expect(classified.message).toMatch(/Input error/);
    }
    expect(classifyName("Architect.AI4")).toEqual({ ok: true, name: "architect.ai4" });
    const http = await dispatch("GET", "/api/verify/not-a-name");
    expect(http.status).toBe(400);
    const outcome = interpretHttp(http.status, http.body);
    expect(outcome.kind).toBe("input_error");
    if (outcome.kind === "input_error") expect(outcome.message).toMatch(/Input error/);
    const missing = await dispatch("GET", "/api/no-such-route");
    expect(missing.status).toBe(404);
    expect(interpretHttp(missing.status, missing.body).kind).toBe("route_error");
  });

  it("subject mismatch fixture renders conflict", () => {
    const view = presentFixture(loadFixture("subject-mismatch.json"));
    expect(view.finalStatus).toBe("conflict");
    expect(view.binding.subjectMatch).toBe("mismatch");
    expect(renderFixture(view)).toContain('data-headline="CONFLICT"');
    expect(renderFixture(view)).toContain("Protocol status: conflict");
    expect(renderFixture(view)).toContain("SIMULATED / NOT ON-CHAIN");
  });

  it("owner mismatch fixture renders conflict", () => {
    const view = presentFixture(loadFixture("owner-mismatch.json"));
    expect(view.finalStatus).toBe("conflict");
    expect(view.binding.issuerOwnerMatch).toBe("mismatch");
    expect(renderFixture(view)).toContain('data-headline="CONFLICT"');
    expect(renderFixture(view)).toContain("Protocol status: conflict");
  });

  it("unsupported schema fixture renders unsupported", () => {
    const view = presentFixture(loadFixture("unsupported-schema.json"));
    expect(view.finalStatus).toBe("unsupported");
    expect(view.manifest.schemaVersion).toBe("ai4.proof-manifest.v9");
    expect(renderFixture(view)).toContain('data-headline="UNSUPPORTED"');
    expect(renderFixture(view)).toContain("Protocol status: unsupported");
  });

  it("unavailable transport fixture renders unavailable", () => {
    const view = presentFixture(loadFixture("unavailable-transport.json"));
    expect(view.finalStatus).toBe("unavailable");
    expect(view.manifest.fetchStatus).toBe("transport failed");
    expect(renderFixture(view)).toContain('data-headline="UNAVAILABLE"');
    expect(renderFixture(view)).toContain("Protocol status: unavailable");
    expect(renderFixture(view)).not.toContain('data-headline="VERIFIED"');
  });

  it("reads JSON status when HTTP status disagrees", () => {
    const conflictOn200 = interpretHttp(200, {
      ok: false,
      name: "architect.ai4",
      proof_manifest: {
        status: "conflict",
        uri: null,
        final_url: null,
        declared_sha256: null,
        computed_sha256: null,
        schema_version: null,
        subject_name: "other.ai4",
      },
      domain_binding: { status: "conflict", namehash: null, owner: null },
      identity_binding: "unavailable",
      notes: ["subject mismatch"],
    });
    expect(conflictOn200.kind).toBe("live");
    if (conflictOn200.kind === "live") {
      expect(conflictOn200.view.finalStatus).toBe("conflict");
      expect(conflictOn200.view.verifierConnected).toBe(true);
    }

    const unavailableOn200 = interpretHttp(200, presentLive(absentArchitect()));
    expect(unavailableOn200.kind).toBe("live");
    if (unavailableOn200.kind === "live") expect(unavailableOn200.view.finalStatus).toBe("unavailable");

    const forged = interpretHttp(200, { ...presentLive(absentArchitect()), status: "verified", finalStatus: "verified" });
    expect(forged.kind).toBe("live");
    if (forged.kind === "live") expect(forged.view.finalStatus).toBe("unavailable");
  });

  it("keeps public copy free of em dashes", () => {
    for (const name of ["index.html", "app.js", "styles.css", "states.md"]) {
      const text = readFileSync(new URL(`../verify/${name}`, import.meta.url), "utf8");
      expect(text.includes("\u2014")).toBe(false);
      expect(text.includes("\u2013")).toBe(false);
    }
    const page = readFileSync(new URL("../verify/index.html", import.meta.url), "utf8");
    expect(page).toContain("AI⁴ Verify");
    expect(page).toContain("Verify the integrity and ownership binding of a .ai4 name.");
    expect(page).toContain("It does not establish truth, reputation, authorization, safety, endorsement, or endpoint quality.");
    const boundary = page.slice(page.indexOf("boundary-prominent"), page.indexOf("</section>"));
    expect(boundary).not.toContain("AI⁴ Proof evaluates evidence and claims.");
    expect(page).toContain("<summary>How it fits</summary>");
    expect(page).toContain("AI⁴ Proof evaluates evidence and claims.");
    expect(page).toContain("AI⁴ Resolver is resolution plumbing.");
  });
});
