export const FINAL_STATUSES: readonly ["verified", "declared", "unavailable", "unsupported", "conflict"];
export const VERIFICATION_BOUNDARY: string;
export const DOMAIN_ACTIVATION_PENDING: string;

export type FinalStatus = "verified" | "declared" | "unavailable" | "unsupported" | "conflict";

export interface ClassifiedName {
  ok: true;
  name: string;
}

export interface NameError {
  ok: false;
  message: string;
}

export interface LiveIdentity {
  normalizedName: string | null;
  chain: string | null;
  registry: string | null;
  tokenId: string | null;
  namehash: string | null;
  owner: string | null;
  resolver: string | null;
}

export interface LiveLookup {
  context: "live";
  verifierConnected?: false;
  name: string;
  found: boolean;
  proofRead: "ok" | "failed";
  proofRecords: { "ai4.proof": string | null; "ai4.proof.sha256": string | null };
  identity: LiveIdentity | null;
  identityBinding: string;
  notes: string[];
  label?: never;
}

export interface VerifyView {
  context: "live" | "fixture";
  finalStatus: FinalStatus;
  status: FinalStatus;
  uiCopy: string | null;
  panelLabel: string | null;
  simulationLabel: string | null;
  name: string;
  verifierConnected: boolean;
  identity: {
    normalizedName: string;
    chain: string;
    registry: string;
    tokenId: string;
    namehash: string;
    owner: string;
    resolver: string;
  };
  proofRecords: { "ai4.proof": string; "ai4.proof.sha256": string };
  manifest: {
    fetchStatus: string;
    declaredSha256: string;
    computedSha256: string;
    schemaVersion: string;
    subjectName: string;
    finalUrl: string;
  };
  binding: {
    subjectMatch: string;
    issuerNameMatch: string;
    issuerOwnerMatch: string;
    domainBindingStatus: string;
  };
  identityBinding: string;
  identityBindingNote: string;
  boundary: string;
  productionUrl: string | null;
  productionSha256: string | null;
  productionNote: string | null;
  notes: string[];
}

export interface DisplayFixture {
  context: "fixture";
  label: "SIMULATED / NOT ON-CHAIN";
  panel?: string;
  name: string;
  status: FinalStatus;
  identity?: Record<string, string | null>;
  proof_records?: { "ai4.proof"?: string | null; "ai4.proof.sha256"?: string | null };
  manifest?: Record<string, string | null>;
  binding?: Record<string, string | null>;
  identity_binding?: { status?: string; note?: string };
  production_manifest_url?: string | null;
  production_manifest_sha256?: string | null;
  production_note?: string | null;
  notes?: string[];
}

export type HttpOutcome =
  | { kind: "input_error"; message: string }
  | { kind: "route_error"; message: string }
  | { kind: "rejected"; message: string }
  | { kind: "live"; view: VerifyView };

export function classifyName(input: string): ClassifiedName | NameError;
export interface ProtocolFixture {
  context?: string;
  label?: string;
  panel?: string;
  name?: string;
  verifier_http_status?: number;
  protocol?: unknown;
  production_manifest_url?: string | null;
  production_manifest_sha256?: string | null;
  production_note?: string | null;
  notes?: string[];
}

export function presentLive(lookup: LiveLookup): VerifyView;
export function presentFixture(fixture: DisplayFixture): VerifyView;
export function presentProtocolFixture(envelope: ProtocolFixture): VerifyView;
export function interpretHttp(httpStatus: number, body: unknown): HttpOutcome;
export function renderLive(view: VerifyView): string;
export function renderFixture(view: VerifyView): string;
export function paint(
  liveEl: { innerHTML: string },
  fixtureEl: { innerHTML: string },
  liveView: VerifyView,
  fixtureView: VerifyView,
): void;
