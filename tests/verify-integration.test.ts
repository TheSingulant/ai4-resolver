import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createVerificationServer } from "../src/api.js";
import { unsNamehash } from "../src/uns.js";
import {
  interpretHttp,
  presentProtocolFixture,
  renderFixture,
  renderLive,
} from "../verify/app.js";
import {
  LIVE_OWNER,
  PRODUCTION_MANIFEST_SHA256,
  PRODUCTION_MANIFEST_URL,
  probeVerifier,
} from "../verify/injected-verifier.js";
import { createVerifyServer, dispatch } from "../verify/server.js";

const PRODUCTION_ARTIFACT_SHA = "6a82795a091d5aa903cfacd063ea1250d2766a09450cfebe4e92099cf905cb29";

// Current holder of architect.ai4 after the 2026-11-22 transfer. LIVE_OWNER stays the
// owner recorded in the simulated fixtures.
const CURRENT_ARCHITECT_OWNER = "0xEe6EB1CbEd38f170031F1657f8257DC113c314E1";

interface ProtocolBody {
  ok?: boolean;
  name?: string;
  proof_manifest?: {
    status?: string;
    uri?: string | null;
    final_url?: string | null;
    declared_sha256?: string | null;
    computed_sha256?: string | null;
    schema_version?: string | null;
    subject_name?: string | null;
  };
  domain_binding?: { status?: string; owner?: string | null; namehash?: string | null };
  identity_binding?: string;
  identity_display?: {
    failed?: boolean;
    normalizedName?: string | null;
    chain?: string | null;
    registry?: string | null;
    tokenId?: string | null;
    namehash?: string | null;
    owner?: string | null;
    resolver?: string | null;
    ownerDisagreement?: boolean;
    namehashDisagreement?: boolean;
    warnings?: string[];
  };
  notes?: string[];
}

interface SimBody {
  context?: string;
  label?: string;
  panel?: string;
  verifier_http_status?: number;
  protocol: ProtocolBody;
  identity_display?: unknown;
  production_manifest_url?: string | null;
  production_manifest_sha256?: string | null;
  production_note?: string | null;
  notes?: string[];
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function sim(id: string): Promise<{ status: number; body: SimBody }> {
  const result = await dispatch("GET", `/api/sim/${id}`);
  return { status: result.status, body: result.body as SimBody };
}

function headline(html: string): string | null {
  const match = /data-headline="([^"]+)"/.exec(html);
  return match?.[1] ?? null;
}

describe("verifier integration", () => {
  it("A. live architect.ai4 is unavailable and the UI says DOMAIN ACTIVATION PENDING", async () => {
    const verifier = createVerificationServer();
    const verifierUrl = await listen(verifier);
    const ui = createVerifyServer({ verifierUrl });
    const uiUrl = await listen(ui);
    try {
      const direct = await fetch(`${verifierUrl}/verify/${encodeURIComponent("architect.ai4")}`);
      const directBody = (await direct.json()) as ProtocolBody;
      expect(direct.status).toBe(422);
      expect(directBody.proof_manifest?.status).toBe("unavailable");
      expect(directBody.proof_manifest?.uri ?? null).toBeNull();
      expect(directBody.proof_manifest?.declared_sha256 ?? null).toBeNull();
      expect(directBody.domain_binding?.owner).toBe(CURRENT_ARCHITECT_OWNER);
      expect(directBody.identity_binding).toBe("unavailable");
      expect(directBody.identity_display).toBeUndefined();
      expect(JSON.stringify(directBody)).not.toContain(PRODUCTION_MANIFEST_URL);
      expect(JSON.stringify(directBody)).not.toContain(PRODUCTION_MANIFEST_SHA256);

      const proxied = await fetch(`${uiUrl}/api/verify/${encodeURIComponent("architect.ai4")}`);
      const proxiedBody = (await proxied.json()) as ProtocolBody;
      expect(proxied.status).toBe(422);
      expect(proxiedBody.proof_manifest?.status).toBe("unavailable");
      const hashed = unsNamehash("architect.ai4");
      const display = proxiedBody.identity_display;
      expect(display?.failed).toBe(false);
      expect(display?.normalizedName).toBe("architect.ai4");
      expect(display?.chain).toBe("eip155:137 (Polygon)");
      expect(display?.registry).toBe("0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f");
      expect(display?.tokenId).toBe(hashed.decimal);
      expect(display?.namehash).toBe(hashed.hex);
      expect(display?.owner).toBe(CURRENT_ARCHITECT_OWNER);
      expect(display?.resolver).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(display?.ownerDisagreement).toBe(false);
      expect(display?.namehashDisagreement).toBe(false);
      expect(proxiedBody.proof_manifest?.uri ?? null).toBeNull();
      const outcome = interpretHttp(proxied.status, proxiedBody);
      expect(outcome.kind).toBe("live");
      if (outcome.kind !== "live") return;
      const html = renderLive(outcome.view);
      expect(headline(html)).toBe("DOMAIN ACTIVATION PENDING");
      expect(html).toContain("Protocol status: unavailable");
      expect(html).toContain(CURRENT_ARCHITECT_OWNER);
      expect(html).toContain("eip155:137 (Polygon)");
      expect(html).toContain("0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f");
      expect(html).toContain(hashed.decimal);
      expect(html).toContain(hashed.hex);
      expect(html).toContain(display?.resolver ?? "");
      expect(html.toLowerCase()).not.toContain("verified");
      expect(html).not.toContain(PRODUCTION_MANIFEST_URL);
      expect(html).not.toContain(PRODUCTION_MANIFEST_SHA256);
      expect(html).not.toContain("SIMULATED / NOT ON-CHAIN");
      expect(html).toContain("ERC-8004 binding status: unavailable");
    } finally {
      await close(ui);
      await close(verifier);
    }
  }, 60_000);

  it("B. valid injected fixture is HTTP 200 verified and stays simulated", async () => {
    const ui = createVerifyServer({ verifierUrl: null });
    const uiUrl = await listen(ui);
    try {
      const response = await fetch(`${uiUrl}/api/sim/verified-fixture`);
      const body = (await response.json()) as SimBody;
      expect(response.status).toBe(200);
      expect(body.verifier_http_status).toBe(200);
      expect(body.context).toBe("fixture");
      expect(body.label).toBe("SIMULATED / NOT ON-CHAIN");
      expect(body.identity_display).toBeUndefined();
      expect(body.protocol.proof_manifest?.status).toBe("verified");
      expect(body.protocol.ok).toBe(true);
      const view = presentProtocolFixture(body);
      const html = renderFixture(view);
      expect(headline(html)).toBe("VERIFIED");
      expect(html).toContain("Protocol status: verified");
      expect(html).toContain("SIMULATED / NOT ON-CHAIN");
      expect(html).toContain("Not backed by live UNS records");
      expect(html).toContain("not live domain verification");
      expect(() => renderLive(view)).toThrow(/Simulated panel/);
      expect(interpretHttp(response.status, body).kind).toBe("rejected");
    } finally {
      await close(ui);
    }
  }, 30_000);

  it("C. digest mismatch is HTTP 422 conflict and hides the computed digest", async () => {
    const result = await sim("digest-mismatch");
    expect(result.status).toBe(422);
    expect(result.body.verifier_http_status).toBe(422);
    expect(result.body.protocol.proof_manifest?.status).toBe("conflict");
    expect(result.body.protocol.proof_manifest?.computed_sha256 ?? null).toBeNull();
    expect(headline(renderFixture(presentProtocolFixture(result.body)))).toBe("CONFLICT");
  }, 30_000);

  it("D. subject mismatch is HTTP 422 conflict", async () => {
    const result = await sim("subject-mismatch");
    expect(result.status).toBe(422);
    expect(result.body.protocol.proof_manifest?.status).toBe("conflict");
    expect(result.body.protocol.proof_manifest?.subject_name).toBe("other.ai4");
    expect(headline(renderFixture(presentProtocolFixture(result.body)))).toBe("CONFLICT");
  }, 30_000);

  it("E. issuer owner mismatch is HTTP 422 conflict", async () => {
    const result = await sim("owner-mismatch");
    expect(result.status).toBe(422);
    expect(result.body.protocol.proof_manifest?.status).toBe("conflict");
    expect(headline(renderFixture(presentProtocolFixture(result.body)))).toBe("CONFLICT");
  }, 30_000);

  it("F. unsupported schema is HTTP 422 unsupported", async () => {
    const result = await sim("unsupported-schema");
    expect(result.status).toBe(422);
    expect(result.body.protocol.proof_manifest?.status).toBe("unsupported");
    expect(headline(renderFixture(presentProtocolFixture(result.body)))).toBe("UNSUPPORTED");
  }, 30_000);

  it("G. transport failure is HTTP 422 unavailable", async () => {
    const result = await sim("transport-unavailable");
    expect(result.status).toBe(422);
    expect(result.body.protocol.proof_manifest?.status).toBe("unavailable");
    expect(result.body.protocol.proof_manifest?.uri).toBe("https://example.com/ai4-fixture-manifest.json");
    expect(headline(renderFixture(presentProtocolFixture(result.body)))).toBe("UNAVAILABLE");
  }, 30_000);

  it("H and I. invalid input is HTTP 400 and unknown routes are HTTP 404", async () => {
    const invalid = await probeVerifier("/verify/not-a-name");
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ error: "verification_failed" });

    const uiInvalid = await dispatch("GET", "/api/verify/not-a-name");
    expect(uiInvalid.status).toBe(400);
    expect(interpretHttp(uiInvalid.status, uiInvalid.body).kind).toBe("input_error");

    const unknown = await probeVerifier("/no-such-route");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ error: "not_found" });

    const uiUnknown = await dispatch("GET", "/api/no-such-route");
    expect(uiUnknown.status).toBe(404);
    expect(interpretHttp(uiUnknown.status, uiUnknown.body).kind).toBe("route_error");
  });

  it("J. a fixture result cannot render as live domain verification", async () => {
    const result = await sim("verified-fixture");
    expect(interpretHttp(200, result.body).kind).toBe("rejected");
    const simulated = presentProtocolFixture(result.body);
    expect(simulated.context).toBe("fixture");
    expect(() => renderLive(simulated)).toThrow(/Simulated panel/);
    const live = interpretHttp(422, {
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
      domain_binding: { status: "unavailable", owner: LIVE_OWNER },
      identity_binding: "unavailable",
      notes: [],
    });
    expect(live.kind).toBe("live");
    if (live.kind !== "live") return;
    const html = renderLive(live.view);
    expect(headline(html)).toBe("DOMAIN ACTIVATION PENDING");
    expect(html).not.toContain(PRODUCTION_MANIFEST_URL);
    expect(html).not.toContain("SIMULATED / NOT ON-CHAIN");
  }, 30_000);

  it("K. the UI follows JSON protocol status when the HTTP code disagrees", () => {
    const verifiedOn422 = interpretHttp(422, {
      ok: false,
      name: "fixture.ai4",
      proof_manifest: {
        status: "verified",
        uri: "https://example.com/ai4-fixture-manifest.json",
        final_url: "https://example.com/ai4-fixture-manifest.json",
        declared_sha256: "a".repeat(64),
        computed_sha256: "a".repeat(64),
        schema_version: "ai4.proof-manifest.v1",
        subject_name: "fixture.ai4",
      },
      domain_binding: { status: "verified", owner: LIVE_OWNER },
      identity_binding: "unavailable",
      notes: [],
    });
    expect(verifiedOn422.kind).toBe("live");
    if (verifiedOn422.kind !== "live") return;
    expect(verifiedOn422.view.finalStatus).toBe("verified");
    expect(headline(renderLive(verifiedOn422.view))).toBe("VERIFIED");

    const conflictOn200 = interpretHttp(200, {
      ok: true,
      name: "fixture.ai4",
      proof_manifest: {
        status: "conflict",
        uri: "https://example.com/ai4-fixture-manifest.json",
        final_url: null,
        declared_sha256: null,
        computed_sha256: null,
        schema_version: null,
        subject_name: "other.ai4",
      },
      domain_binding: { status: "conflict", owner: LIVE_OWNER },
      identity_binding: "unavailable",
      notes: [],
    });
    expect(conflictOn200.kind).toBe("live");
    if (conflictOn200.kind !== "live") return;
    expect(conflictOn200.view.finalStatus).toBe("conflict");
    expect(headline(renderLive(conflictOn200.view))).toBe("CONFLICT");
    expect(renderLive(conflictOn200.view)).not.toContain('data-headline="VERIFIED"');
  });

  it("L. ERC-8004 binding does not change proof status", async () => {
    const identityOnly = await sim("erc8004-no-proof");
    expect(identityOnly.status).toBe(422);
    expect(identityOnly.body.protocol.proof_manifest?.status).toBe("unavailable");
    expect(identityOnly.body.protocol.identity_binding).toBe("verified");
    const identityHtml = renderFixture(presentProtocolFixture(identityOnly.body));
    expect(headline(identityHtml)).toBe("UNAVAILABLE");
    expect(identityHtml).toContain("ERC-8004 binding status: verified");
    expect(identityHtml).not.toContain('data-headline="VERIFIED"');

    const proofOnly = await sim("proof-without-erc8004");
    expect(proofOnly.status).toBe(200);
    expect(proofOnly.body.protocol.proof_manifest?.status).toBe("verified");
    expect(proofOnly.body.protocol.identity_binding).toBe("unavailable");
    const proofHtml = renderFixture(presentProtocolFixture(proofOnly.body));
    expect(headline(proofHtml)).toBe("VERIFIED");
    expect(proofHtml).toContain("ERC-8004 binding status: unavailable");
    expect(proofHtml).toContain("SIMULATED / NOT ON-CHAIN");
  }, 30_000);

  it("prepared production manifest verifies only as a simulation", async () => {
    const response = await fetch(PRODUCTION_MANIFEST_URL);
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type") ?? "").toMatch(/application\/json/i);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PRODUCTION_MANIFEST_SHA256);
    const manifest = JSON.parse(bytes.toString("utf8")) as {
      schema_version?: string;
      subject?: { name?: string };
      issuer?: { name?: string; owner?: string };
      artifact?: { sha256?: string };
    };
    expect(manifest.schema_version).toBe("ai4.proof-manifest.v1");
    expect(manifest.subject?.name).toBe("architect.ai4");
    expect(manifest.issuer?.name).toBe("architect.ai4");
    expect(manifest.issuer?.owner).toBe(LIVE_OWNER);
    expect(manifest.artifact?.sha256).toBe(PRODUCTION_ARTIFACT_SHA);

    const result = await sim("production-manifest");
    expect(result.status).toBe(200);
    expect(result.body.verifier_http_status).toBe(200);
    expect(result.body.protocol.proof_manifest?.status).toBe("verified");
    expect(result.body.protocol.proof_manifest?.computed_sha256).toBe(PRODUCTION_MANIFEST_SHA256);
    expect(result.body.protocol.proof_manifest?.schema_version).toBe("ai4.proof-manifest.v1");
    expect(result.body.protocol.proof_manifest?.subject_name).toBe("architect.ai4");
    expect(result.body.protocol.domain_binding?.owner).toBe(LIVE_OWNER);
    const html = renderFixture(presentProtocolFixture(result.body));
    expect(html).toContain("PREPARED MANIFEST");
    expect(html).toContain("SIMULATED / NOT ON-CHAIN");
    expect(html).toContain("not live domain verification");
    expect(headline(html)).toBe("VERIFIED");
    expect(() => renderLive(presentProtocolFixture(result.body))).toThrow(/Simulated panel/);
  }, 60_000);

  it("M. public Verify files contain zero em dashes", () => {
    const root = path.resolve(new URL("../verify", import.meta.url).pathname);
    const files = collect(root).filter((file) => /\.(html|css|js|md)$/.test(file));
    expect(files.length).toBeGreaterThan(0);
    let count = 0;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const found = text.match(/\u2014/g);
      count += found?.length ?? 0;
    }
    expect(count).toBe(0);
  });
});

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collect(full));
    else out.push(full);
  }
  return out;
}
