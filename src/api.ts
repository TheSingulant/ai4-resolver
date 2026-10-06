import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolveAgent, type ResolveOptions } from "./resolve.js";
import type { AgentProfile } from "./types.js";

export interface VerificationResponse {
  ok: boolean;
  name: string;
  domain_binding: {
    status: "verified" | "declared" | "conflict" | "unavailable" | "unsupported";
    rule: "ai4-proof-domain-v0.1";
    namehash: string | null;
    owner: string | null;
    record_keys: ["ai4.proof", "ai4.proof.sha256"];
  };
  proof_manifest: {
    status: AgentProfile["trust"]["proof_manifest"]["status"];
    uri: string | null;
    final_url: string | null;
    declared_sha256: string | null;
    computed_sha256: string | null;
    schema_version: "ai4.proof-manifest.v1" | null;
    subject_name: string | null;
  };
  identity_binding: AgentProfile["binding"]["status"];
  overall: AgentProfile["status"]["overall"];
  notes: string[];
}

export function verificationView(profile: AgentProfile): VerificationResponse {
  const manifest = profile.trust.proof_manifest;
  let domainStatus: VerificationResponse["domain_binding"]["status"] = manifest.status;
  if (manifest.status === "verified" && manifest.subject_name === profile.name) domainStatus = "verified";
  return {
    ok: manifest.status === "verified",
    name: profile.name,
    domain_binding: {
      status: domainStatus,
      rule: manifest.domain_binding.rule,
      namehash: manifest.domain_binding.namehash,
      owner: manifest.domain_binding.owner,
      record_keys: manifest.domain_binding.record_keys,
    },
    proof_manifest: {
      status: manifest.status,
      uri: manifest.uri,
      final_url: manifest.final_url,
      declared_sha256: manifest.declared_sha256,
      computed_sha256: manifest.computed_sha256,
      schema_version: manifest.schema_version,
      subject_name: manifest.subject_name,
    },
    identity_binding: profile.binding.status,
    overall: profile.status.overall,
    notes: [
      "Domain binding verifies the UNS name/record/manifest relationship only.",
      "It is not a truth, trust, safety, or authorization verdict.",
    ],
  };
}

export async function verifyName(name: string, options: ResolveOptions = {}): Promise<VerificationResponse> {
  return verificationView(await resolveAgent(name, options));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

export function createVerificationServer(options: ResolveOptions = {}) {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET") {
      json(res, 405, { error: "method_not_allowed" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") {
      json(res, 200, { ok: true, service: "ai4-domain-resolver" });
      return;
    }
    const match = /^\/verify\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      json(res, 404, { error: "not_found", routes: ["/healthz", "/verify/{name.ai4}"] });
      return;
    }
    const name = decodeURIComponent(match[1] ?? "");
    try {
      const result = await verifyName(name, options);
      json(res, result.ok ? 200 : 422, result);
    } catch (error) {
      json(res, 400, { error: "verification_failed" });
    }
  });
}
