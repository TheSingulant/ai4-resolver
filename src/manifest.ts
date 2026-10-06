import { createHash } from "node:crypto";
import type { lookup } from "node:dns/promises";
import type tls from "node:tls";
import { getAddress } from "ethers";
import { safeFetchJsonBytes, type PinEvent, type PinnedTlsConnect } from "./safe-fetch.js";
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
  final_url: string | null;
  declared_sha256: string | null;
  computed_sha256: string | null;
  manifest: Ai4ProofManifestV1 | null;
  notes: string[];
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allow = new Set(allowed);
  return Object.keys(value).every((key) => allow.has(key));
}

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
  if (!isObject(input) || !hasOnlyKeys(input, ["schema_version", "subject", "issued_at", "issuer", "artifact", "proof", "metadata"])) return null;
  if (input.schema_version !== "ai4.proof-manifest.v1") return null;
  if (!isObject(input.subject) || !hasOnlyKeys(input.subject, ["name"]) || typeof input.subject.name !== "string") return null;
  try { normalizeAi4Name(input.subject.name); } catch { return null; }
  if (typeof input.issued_at !== "string" || !RFC3339_RE.test(input.issued_at) || Number.isNaN(Date.parse(input.issued_at))) return null;

  if (!isObject(input.issuer) || !hasOnlyKeys(input.issuer, ["type", "name", "owner"])) return null;
  if (input.issuer.type !== "uns-name" || typeof input.issuer.name !== "string") return null;
  try { normalizeAi4Name(input.issuer.name); } catch { return null; }
  if (input.issuer.owner !== undefined && input.issuer.owner !== null) {
    if (typeof input.issuer.owner !== "string") return null;
    try { getAddress(input.issuer.owner); } catch { return null; }
  }

  if (!isObject(input.artifact) || !hasOnlyKeys(input.artifact, ["uri", "sha256", "media_type"])) return null;
  if (typeof input.artifact.uri !== "string" || typeof input.artifact.sha256 !== "string") return null;
  if (!parseHttpsUri(input.artifact.uri) || !SHA256_RE.test(input.artifact.sha256)) return null;
  if (input.artifact.media_type !== undefined && input.artifact.media_type !== null && typeof input.artifact.media_type !== "string") return null;

  if (input.proof !== undefined && input.proof !== null) {
    if (!isObject(input.proof) || !hasOnlyKeys(input.proof, ["uri", "sha256"])) return null;
    if (typeof input.proof.uri !== "string" || !parseHttpsUri(input.proof.uri)) return null;
    if (input.proof.sha256 !== undefined && input.proof.sha256 !== null) {
      if (typeof input.proof.sha256 !== "string" || !SHA256_RE.test(input.proof.sha256)) return null;
    }
  }

  if (input.metadata !== undefined) {
    if (!isObject(input.metadata)) return null;
    for (const value of Object.values(input.metadata)) {
      if (value !== null && !["string", "number", "boolean"].includes(typeof value)) return null;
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
    return { status: "unavailable", uri: null, final_url: null, declared_sha256: null, computed_sha256: null, manifest: null, notes: ["No AI⁴ proof declaration records are present."] };
  }
  if (!rawUri || !rawDigest) {
    return { status: "conflict", uri: rawUri || null, final_url: null, declared_sha256: rawDigest || null, computed_sha256: null, manifest: null, notes: ["ai4.proof and ai4.proof.sha256 must be declared together."] };
  }
  const uri = parseHttpsUri(rawUri);
  if (!uri || !SHA256_RE.test(rawDigest)) {
    return { status: "conflict", uri: uri ?? rawUri, final_url: null, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["Proof declaration has an invalid HTTPS URI or SHA-256 digest."] };
  }
  return { status: "declared", uri, final_url: null, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["AI⁴ proof manifest URI and digest are syntactically valid but have not been fetched."] };
}

export async function verifyProofDeclaration(
  name: string,
  records: Record<string, string>,
  fetchImpl?: typeof fetch,
  context: {
    owner?: string | null;
    dnsLookup?: typeof lookup;
    connect?: PinnedTlsConnect;
    ca?: tls.ConnectionOptions["ca"];
    timeoutMs?: number;
    onPin?: (event: PinEvent) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ProofDeclarationResult> {
  const normalized = normalizeAi4Name(name);
  const declaration = inspectProofDeclaration(normalized, records);
  if (declaration.status !== "declared" || !declaration.uri || !declaration.declared_sha256) return declaration;
  const uri = declaration.uri;
  const rawDigest = declaration.declared_sha256;

  let response: Response;
  let bytes: Uint8Array;
  let finalUrl: string;
  try {
    const safe = await safeFetchJsonBytes(uri, fetchImpl, {
      dnsLookup: context.dnsLookup,
      connect: context.connect,
      ca: context.ca,
      timeoutMs: context.timeoutMs,
      onPin: context.onPin,
      signal: context.signal,
    });
    response = safe.response;
    bytes = safe.bytes;
    finalUrl = safe.finalUrl;
  } catch {
    return { status: "unavailable", uri, final_url: null, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["Manifest fetch failed or was rejected by transport policy."] };
  }
  if (!response.ok) {
    return { status: "unavailable", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: [`Manifest fetch returned HTTP ${response.status}.`] };
  }
  const computed = createHash("sha256").update(bytes).digest("hex");
  if (computed !== rawDigest) {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: null, manifest: null, notes: ["Manifest bytes do not match ai4.proof.sha256."] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest: null, notes: ["Manifest bytes match the digest but are not valid JSON."] };
  }

  const manifest = parseProofManifest(parsed);
  if (!manifest) {
    const version = isObject(parsed) && typeof parsed.schema_version === "string" ? parsed.schema_version : null;
    return {
      status: version && version !== "ai4.proof-manifest.v1" ? "unsupported" : "conflict",
      uri,
      final_url: finalUrl,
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
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest subject is not a valid second-level .ai4 name."] };
  }
  if (subject !== normalized) {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: [`Manifest subject ${subject} does not match resolved name ${normalized}.`] };
  }

  let issuerName: string;
  try {
    issuerName = normalizeAi4Name(manifest.issuer.name);
  } catch {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest issuer name is not a valid second-level .ai4 name."] };
  }
  if (issuerName !== normalized) {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: [`Manifest issuer ${issuerName} does not match resolved name ${normalized}.`] };
  }
  if (!manifest.issuer.owner || !context.owner) {
    return {
      status: "declared",
      uri,
      final_url: finalUrl,
      declared_sha256: rawDigest,
      computed_sha256: computed,
      manifest,
      notes: ["Manifest integrity, subject, and issuer-name binding verified, but owner binding is absent. Domain binding is not fully verified."]
    };
  }
  try {
    if (getAddress(manifest.issuer.owner) !== getAddress(context.owner)) {
      return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest issuer owner does not match the resolved UNS owner."] };
    }
  } catch {
    return { status: "conflict", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest or resolved owner address is invalid."] };
  }

  return { status: "verified", uri, final_url: finalUrl, declared_sha256: rawDigest, computed_sha256: computed, manifest, notes: ["Manifest integrity, subject, issuer name, and UNS owner binding verified. This is not a trust or truth judgment."] };
}
