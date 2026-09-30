import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { inspectProofDeclaration, verifyProofDeclaration } from "../src/manifest.js";

function bodyFor(name = "architect.ai4") {
  return JSON.stringify({
    schema_version: "ai4.proof-manifest.v1",
    subject: { name },
    issued_at: "2026-09-30T18:00:00Z",
    issuer: { type: "uns-name", name: "architect.ai4", owner: null },
    artifact: {
      uri: "https://www.thesingulant.ai/proof/example.json",
      sha256: "a".repeat(64),
      media_type: "application/json"
    }
  });
}

describe("inspectProofDeclaration", () => {
  it("accepts a complete declaration without fetching it", () => {
    const result = inspectProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.com/manifest.json",
      "ai4.proof.sha256": "b".repeat(64)
    });
    expect(result.status).toBe("declared");
    expect(result.uri).toBe("https://example.com/manifest.json");
  });

  it("rejects non-https proof pointers", () => {
    const result = inspectProofDeclaration("architect.ai4", {
      "ai4.proof": "http://example.com/manifest.json",
      "ai4.proof.sha256": "b".repeat(64)
    });
    expect(result.status).toBe("conflict");
  });
});

describe("verifyProofDeclaration", () => {
  it("returns unavailable when no declaration exists", async () => {
    const result = await verifyProofDeclaration("architect.ai4", {});
    expect(result.status).toBe("unavailable");
  });

  it("rejects incomplete declarations", async () => {
    const result = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.com/manifest.json"
    });
    expect(result.status).toBe("conflict");
  });

  it("verifies digest and subject binding", async () => {
    const body = bodyFor();
    const digest = createHash("sha256").update(body).digest("hex");
    const fetchImpl = async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    const result = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.com/manifest.json",
      "ai4.proof.sha256": digest
    }, fetchImpl as typeof fetch, { allowTestFetch: true });
    expect(result.status).toBe("verified");
    expect(result.computed_sha256).toBe(digest);
  });

  it("detects an issuer mismatch", async () => {
    const body = JSON.stringify({
      schema_version: "ai4.proof-manifest.v1",
      subject: { name: "architect.ai4" },
      issued_at: "2026-09-30T18:00:00Z",
      issuer: { type: "uns-name", name: "other.ai4", owner: null },
      artifact: {
        uri: "https://www.thesingulant.ai/proof/example.json",
        sha256: "a".repeat(64),
        media_type: "application/json"
      }
    });
    const digest = createHash("sha256").update(body).digest("hex");
    const fetchImpl = async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    const result = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.com/manifest.json",
      "ai4.proof.sha256": digest
    }, fetchImpl as typeof fetch, { allowTestFetch: true });
    expect(result.status).toBe("conflict");
  });

  it("detects a subject mismatch", async () => {
    const body = bodyFor("other.ai4");
    const digest = createHash("sha256").update(body).digest("hex");
    const fetchImpl = async () => new Response(body, { status: 200 });
    const result = await verifyProofDeclaration("architect.ai4", {
      "ai4.proof": "https://example.com/manifest.json",
      "ai4.proof.sha256": digest
    }, fetchImpl as typeof fetch, { allowTestFetch: true });
    expect(result.status).toBe("conflict");
  });
});
