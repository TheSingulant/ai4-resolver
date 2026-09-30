import { createHash } from "node:crypto";
import { normalizeAi4Name } from "./uns.js";

export const AI4_PROOF_RECORD = "ai4.proof";
export const AI4_PROOF_SHA256_RECORD = "ai4.proof.sha256";

export type ProofDeclarationStatus =
  | "unavailable"
  | "declared"
  | "verified"
  | "conflict"
  | "unsupported";

export interface Ai4ProofManifestV1 {
  schema_version: "ai4.proof-manifest.v1";
  subject: { name: string };
  issued_at: string;
  issuer: { type: "uns-name"; name: string; owner?: string | null };
  artifact: { uri: string; sha256: string; media_type?: string | null };
  proof?: { uri: string; sha256?: string | null } | null;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ProofDeclarationResult {
  status: ProofDeclarationStatus;
  uri: string | null;
  declared_sha256: string | null;
  computed_sha256: string | null;
  manifest: Ai4ProofManifestV1 | null;
  notes: string[];
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function parseHttpsUri(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseProofManifest(input: unknown): Ai4ProofManifestV1 | null {
  if (!isObject(input) || input.schema_version !== "ai4.proof-manifest.v1") return null;
  if (!isObject(input.subject) || typeof input.subject.name !== "string") return null;
  if (typeof input.issued_at !== "string" || Number.isNaN(Date.parse(input.issued_at))) return null;
  if (!isObject(input.issuer) || input.issuer.type !== "uns-name" || typeof input.issuer.name !== "string") return null;
  if (!isObject(input.artifact) || typeof input.artifact.uri !== "string" || typeof input.artifact.sha256 !== "string") return null;
  if (!parseHttpsUri(input.artifact.uri) || !SHA256_RE.test(input.artifact.sha256)) return null;
  if (input.proof !== undefined && input.proof !== null) {
    if (!isObject(input.proof) || typeof input.proof.uri !== "string" || !parseHttpsUri(input.proof.uri)) return null;
    if (input.proof.sha256 !== undefined && input.proof.sha256 !== null) {
      if (typeof input.proof.sha256 !== "string" || !SHA256_RE.test(input.proof.sha256)) return null;
    }
  }
  return input as unknown as Ai4ProofManifestV1;
}

export function inspectProofDeclaration(
  name: string,
  records: Record<string, string>,
): ProofDeclarationResult {
  normalizeAi4Name(name);
  const rawUri = records[AI4_PROOF_RECORD]?.trim() ?? "";
  const rawDigest = records[AI4_PROOF_SHA256_RECORD]?.trim() ?? "";
  if (!rawUri && !rawDigest) {
    return { status: "unavailable", uri: null, declared_sha256: null, computed_sha256: null, manifest: null, notes: ["No AI⁴ proof declaration records are present."] };
  }
  if (!rawUri || !rawDigest) {
    return { status: "conflict", uri: rawUri || null, declared_sha256: rawDigest || null, computed_sha256: null, manifest: null, notes: ["ai4.proof and ai4.proof.sha256 must be declared together."] };
  }
  const uri = parseHttpsUri(rawUri);
  if (!uri || !SHA256_RE.test(rawDigest)) {
    return { status: "conflict", uri: uri ?? rawUri, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["Proof declaration has an invalid HTTPS URI or SHA-256 digest."] };
  }
  return { status: "declared", uri, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["AI⁴ proof manifest URI and digest are syntactically valid but have not been fetched."] };
}

export async function verifyProofDeclaration(
  name: string,
  records: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<ProofDeclarationResult> {
  const normalized = normalizeAi4Name(name);
  const declaration = inspectProofDeclaration(normalized, records);
  if (declaration.status !== "declared" || !declaration.uri || !declaration.declared_sha256) return declaration;
  const uri = declaration.uri;
  const rawDigest = declaration.declared_sha256;

  let response: Response;
  try {
    response = await fetchImpl(uri, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { status: "unavailable", uri, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: [`Manifest fetch failed: ${detail}`] };
  }
  if (!response.ok) {
    return { status: "unavailable", uri, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: [`Manifest fetch returned HTTP ${response.status}.`] };
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  const computed = createHash("sha256").update(bytes).digest("hex");
  if (computed !== rawDigest) {
    return { status: "conflict", uri, declared_sha256: rawDigest, computed_sha256: computed, manifest: null, notes: ["Manifest bytes do not match ai4.proof.sha256."] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { status: "conflict", uri, declared_sha256: rawDigest, computed_sha256: computed, manifest: null, notes: ["Manifest bytes match the digest but are not valid JSON."] };
  }

  const manifest = parseProofManifest(parsed);
  if (!manifest) {
    const version = isObject(parsed) && typeof parsed.schema_version === "string" ? parsed.schema_version : null;
    return {
      status: version && version !== "ai4.proof-manifest.v1" ? "unsupported" : "conflict",
      uri,
      declared_sha256: rawDigest,
      computed_sha256: computed,
      manifest: null,
      notes: [version ? `Unsupported or invalid manifest schema: ${version}.` : "Manifest does not conform to AI⁴ proof manifest v1."],
    };
  }

  let subject: string;
  try {
    subject = normalizeAi4Name(manifest.subject.name);
  } catch {
    return { status: "conflict", uri, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest subject is not a valid second-level .ai4 name."] };
  }
  if (subject !== normalized) {
    return { status: "conflict", uri, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: [`Manifest subject ${subject} does not match resolved name ${normalized}.`] };
  }

  return { status: "verified", uri, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest integrity and subject binding verified. This is not a trust or truth judgment."] };
}
