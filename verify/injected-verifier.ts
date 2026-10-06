/**
 * Local integration harness.
 * Runs the verifier HTTP server with injected UNS reads and manifest transport.
 * Does not write domain records and does not change proof status rules.
 */

import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createVerificationServer, type VerificationResponse } from "../src/api.js";
import type { ResolveOptions } from "../src/resolve.js";
import type { ChainIdentityRead, UnsResolution } from "../src/types.js";
import { unsNamehash } from "../src/uns.js";

export const PRODUCTION_MANIFEST_URL = "https://www.thesingulant.ai/proof/manifests/architect-ai4.json";
export const PRODUCTION_MANIFEST_SHA256 = "0d8e6572588523f262ed45598e72835f791922d9d18df0705702185a616c6fae";
export const LIVE_OWNER = "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D";

const RESOLVER = "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f";
const FIXTURE_NAME = "fixture.ai4";
const FIXTURE_URL = "https://example.com/ai4-fixture-manifest.json";
const OTHER_OWNER = "0x1111111111111111111111111111111111111111";
const ERC_POINTER = "eip155:137/erc721:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432/7";

export const SIM_CASES = [
  "verified-fixture",
  "production-manifest",
  "digest-mismatch",
  "subject-mismatch",
  "owner-mismatch",
  "unsupported-schema",
  "transport-unavailable",
  "erc8004-no-proof",
  "proof-without-erc8004",
] as const;

export type SimCase = (typeof SIM_CASES)[number];

export function isSimCase(value: string): value is SimCase {
  return (SIM_CASES as readonly string[]).includes(value);
}

export interface InjectedVerification {
  id: SimCase;
  name: string;
  panel: string;
  httpStatus: number;
  body: VerificationResponse;
  productionUrl: string | null;
  productionSha: string | null;
  productionNote: string | null;
  notes: string[];
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("verifier did not bind a port"));
        return;
      }
      resolve((address as AddressInfo).port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export async function probeVerifier(
  path: string,
  options: ResolveOptions = {},
): Promise<{ status: number; body: unknown }> {
  const server = createVerificationServer(options);
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" });
    const body: unknown = await response.json().catch(() => null);
    return { status: response.status, body };
  } finally {
    await close(server);
  }
}

function resolution(name: string, owner: string, records: Record<string, string>): UnsResolution {
  const hashed = unsNamehash(name);
  return {
    name,
    tokenId: hashed.decimal,
    namehash: hashed.hex,
    owner,
    resolver: RESOLVER,
    records,
    source: "fixture",
    rpcSource: null,
    found: true,
    notes: ["SIMULATED / NOT ON-CHAIN. Injected records. No Polygon call was made."],
  };
}

function manifestDocument(input: {
  subject: string;
  issuerName: string;
  owner: string;
  schema?: string;
}): string {
  return JSON.stringify({
    schema_version: input.schema ?? "ai4.proof-manifest.v1",
    subject: { name: input.subject },
    issued_at: "2026-10-01T07:55:00Z",
    issuer: { type: "uns-name", name: input.issuerName, owner: input.owner },
    artifact: {
      uri: "https://example.com/artifact.json",
      sha256: "a".repeat(64),
      media_type: "application/json",
    },
  });
}

function digestOf(bytes: string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function jsonFetch(bytes: string): typeof fetch {
  return (async () =>
    new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error("injected transport failure");
  }) as typeof fetch;
}

function ercChain(owner: string): ChainIdentityRead {
  return {
    agentUri: "https://example.com/agent.json",
    nftOwner: owner,
    agentWallet: null,
    registration: {
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: "fixture.ai4 simulated",
      services: [{ name: "web", endpoint: "https://example.com/" }],
      registrations: [
        { agentId: 7, agentRegistry: "eip155:137:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" },
      ],
    },
    notes: ["SIMULATED / NOT ON-CHAIN. Identity fields were injected. No registry call was made."],
    error: null,
  };
}

interface Scenario {
  name: string;
  panel: string;
  options: ResolveOptions;
  productionUrl: string | null;
  productionSha: string | null;
  productionNote: string | null;
  notes: string[];
}

function proofScenario(input: {
  id: string;
  name: string;
  panel: string;
  owner: string;
  records: Record<string, string>;
  manifestFetchImpl?: typeof fetch;
  identity?: boolean;
  productionUrl?: string | null;
  productionSha?: string | null;
  productionNote?: string | null;
  notes: string[];
}): Scenario {
  return {
    name: input.name,
    panel: input.panel,
    options: {
      unsReader: async (requested) => {
        if (requested !== input.name) throw new Error("injected reader name mismatch");
        return resolution(input.name, input.owner, input.records);
      },
      manifestFetchImpl: input.manifestFetchImpl,
      identityReader: input.identity ? async () => ercChain(input.owner) : undefined,
    },
    productionUrl: input.productionUrl ?? null,
    productionSha: input.productionSha ?? null,
    productionNote: input.productionNote ?? null,
    notes: input.notes,
  };
}

function scenarioFor(id: SimCase): Scenario {
  const fixtureNote = "Injected fixture through the real verifier. Not backed by live UNS records. This is not live domain verification.";
  if (id === "verified-fixture") {
    const bytes = manifestDocument({ subject: FIXTURE_NAME, issuerName: FIXTURE_NAME, owner: LIVE_OWNER });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
      manifestFetchImpl: jsonFetch(bytes),
      notes: [fixtureNote],
    });
  }
  if (id === "production-manifest") {
    return proofScenario({
      id,
      name: "architect.ai4",
      panel: "PREPARED MANIFEST",
      owner: LIVE_OWNER,
      records: {
        "ai4.proof": PRODUCTION_MANIFEST_URL,
        "ai4.proof.sha256": PRODUCTION_MANIFEST_SHA256,
      },
      productionUrl: PRODUCTION_MANIFEST_URL,
      productionSha: PRODUCTION_MANIFEST_SHA256,
      productionNote:
        "Prepared manifest fetched from the published HTTPS URL by the real verifier. UNS proof records are not live. This is not live domain verification.",
      notes: ["SIMULATED / NOT ON-CHAIN. Prepared manifest only. Records were not read from UNS."],
    });
  }
  if (id === "digest-mismatch") {
    const bytes = manifestDocument({ subject: FIXTURE_NAME, issuerName: FIXTURE_NAME, owner: LIVE_OWNER });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": "b".repeat(64) },
      manifestFetchImpl: jsonFetch(bytes),
      notes: [fixtureNote, "Declared digest does not match the fetched bytes."],
    });
  }
  if (id === "subject-mismatch") {
    const bytes = manifestDocument({ subject: "other.ai4", issuerName: FIXTURE_NAME, owner: LIVE_OWNER });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
      manifestFetchImpl: jsonFetch(bytes),
      notes: [fixtureNote, "Manifest subject does not match the name."],
    });
  }
  if (id === "owner-mismatch") {
    const bytes = manifestDocument({ subject: FIXTURE_NAME, issuerName: FIXTURE_NAME, owner: OTHER_OWNER });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
      manifestFetchImpl: jsonFetch(bytes),
      notes: [fixtureNote, "Manifest issuer owner does not match the injected UNS owner."],
    });
  }
  if (id === "unsupported-schema") {
    const bytes = manifestDocument({
      subject: FIXTURE_NAME,
      issuerName: FIXTURE_NAME,
      owner: LIVE_OWNER,
      schema: "ai4.proof-manifest.v9",
    });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
      manifestFetchImpl: jsonFetch(bytes),
      notes: [fixtureNote, "Schema is not ai4.proof-manifest.v1."],
    });
  }
  if (id === "transport-unavailable") {
    const bytes = manifestDocument({ subject: FIXTURE_NAME, issuerName: FIXTURE_NAME, owner: LIVE_OWNER });
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
      manifestFetchImpl: failingFetch(),
      notes: [fixtureNote, "Manifest transport failed inside the real verifier."],
    });
  }
  if (id === "erc8004-no-proof") {
    return proofScenario({
      id,
      name: FIXTURE_NAME,
      panel: "FIXTURE VERIFICATION",
      owner: LIVE_OWNER,
      records: { "agent.erc8004": ERC_POINTER },
      identity: true,
      notes: [fixtureNote, "ERC-8004 binding is injected and separate. It does not verify a proof manifest."],
    });
  }
  const bytes = manifestDocument({ subject: FIXTURE_NAME, issuerName: FIXTURE_NAME, owner: LIVE_OWNER });
  return proofScenario({
    id,
    name: FIXTURE_NAME,
    panel: "FIXTURE VERIFICATION",
    owner: LIVE_OWNER,
    records: { "ai4.proof": FIXTURE_URL, "ai4.proof.sha256": digestOf(bytes) },
    manifestFetchImpl: jsonFetch(bytes),
    notes: [fixtureNote, "No ERC-8004 pointer is injected. Proof status does not imply ERC-8004 verification."],
  });
}

export async function runInjectedCase(id: SimCase): Promise<InjectedVerification> {
  const scenario = scenarioFor(id);
  const result = await probeVerifier(`/verify/${encodeURIComponent(scenario.name)}`, scenario.options);
  if (!result.body || typeof result.body !== "object" || !("proof_manifest" in result.body)) {
    throw new Error("verifier did not return a proof manifest");
  }
  return {
    id,
    name: scenario.name,
    panel: scenario.panel,
    httpStatus: result.status,
    body: result.body as VerificationResponse,
    productionUrl: scenario.productionUrl,
    productionSha: scenario.productionSha,
    productionNote: scenario.productionNote,
    notes: scenario.notes,
  };
}
