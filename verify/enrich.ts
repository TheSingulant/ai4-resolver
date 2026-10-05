/**
 * UI-only identity fields for a connected verifier response.
 * Does not change proof status or the verifier protocol object.
 */

import { getAddress } from "ethers";
import type { LiveLookup } from "./app.js";

export interface IdentityDisplay {
  failed: boolean;
  normalizedName: string | null;
  chain: string | null;
  registry: string | null;
  tokenId: string | null;
  namehash: string | null;
  owner: string | null;
  resolver: string | null;
  identityBinding: string | null;
  ownerDisagreement: boolean;
  namehashDisagreement: boolean;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function presentStatus(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function present(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "unavailable") return null;
  return trimmed;
}

function sameOwner(left: string, right: string): boolean {
  try {
    return getAddress(left) === getAddress(right);
  } catch {
    return left.trim().toLowerCase() === right.trim().toLowerCase();
  }
}

function checksumOwner(value: string): string {
  try {
    return getAddress(value);
  } catch {
    return value;
  }
}

function sameHash(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function emptyDisplay(failed: boolean, warning: string | null): IdentityDisplay {
  return {
    failed,
    normalizedName: null,
    chain: null,
    registry: null,
    tokenId: null,
    namehash: null,
    owner: null,
    resolver: null,
    identityBinding: null,
    ownerDisagreement: false,
    namehashDisagreement: false,
    warnings: warning ? [warning] : [],
  };
}

function choosePair(
  verifierValue: string | null,
  lookupValue: string | null,
  same: (left: string, right: string) => boolean,
  normalize: (value: string) => string,
  label: string,
): { value: string | null; disagreement: boolean; warning: string | null } {
  if (verifierValue && lookupValue) {
    if (same(verifierValue, lookupValue)) {
      return { value: normalize(lookupValue), disagreement: false, warning: null };
    }
    return {
      value: null,
      disagreement: true,
      warning: `${label} values disagree. Verifier reports ${verifierValue}. Lookup reports ${lookupValue}.`,
    };
  }
  if (lookupValue) return { value: normalize(lookupValue), disagreement: false, warning: null };
  if (verifierValue) return { value: normalize(verifierValue), disagreement: false, warning: null };
  return { value: null, disagreement: false, warning: null };
}

export function enrichVerifierBody(
  body: unknown,
  lookup: LiveLookup | null,
  lookupFailed: boolean,
): unknown {
  if (!isRecord(body) || !isRecord(body.proof_manifest)) return body;
  const proofStatus = body.proof_manifest.status;
  const domain = isRecord(body.domain_binding) ? body.domain_binding : {};
  const warnings: string[] = [];

  if (lookupFailed || !lookup) {
    const display = emptyDisplay(
      true,
      "Identity lookup failed. Proof status is unchanged. Missing identity fields stay unavailable.",
    );
    return { ...body, identity_display: display, proof_manifest: { ...body.proof_manifest, status: proofStatus } };
  }

  const identity = lookup.identity;
  const display = emptyDisplay(false, null);
  if (identity) {
    display.normalizedName = present(identity.normalizedName);
    display.chain = present(identity.chain);
    display.registry = present(identity.registry);
    display.tokenId = present(identity.tokenId);
    display.resolver = present(identity.resolver);
  }

  const owner = choosePair(
    present(domain.owner),
    present(identity?.owner),
    sameOwner,
    checksumOwner,
    "Owner",
  );
  display.owner = owner.value;
  display.ownerDisagreement = owner.disagreement;
  if (owner.warning) warnings.push(owner.warning);

  const namehash = choosePair(
    present(domain.namehash),
    present(identity?.namehash),
    sameHash,
    (value) => value,
    "Namehash",
  );
  display.namehash = namehash.value;
  display.namehashDisagreement = namehash.disagreement;
  if (namehash.warning) warnings.push(namehash.warning);

  const verifierBinding = presentStatus(body.identity_binding);
  const lookupBinding = presentStatus(lookup.identityBinding);
  if (verifierBinding && lookupBinding && verifierBinding !== lookupBinding) {
    warnings.push(
      `ERC-8004 identity binding values disagree. Verifier reports ${verifierBinding}. Lookup reports ${lookupBinding}.`,
    );
    display.identityBinding = verifierBinding;
  } else {
    display.identityBinding = verifierBinding ?? lookupBinding;
  }

  const protocolName = present(body.name);
  if (display.normalizedName && protocolName && display.normalizedName !== protocolName) {
    warnings.push(
      `Normalized name values disagree. Verifier reports ${protocolName}. Lookup reports ${display.normalizedName}.`,
    );
  }

  display.warnings = warnings;
  return {
    ...body,
    identity_display: display,
    proof_manifest: { ...body.proof_manifest, status: proofStatus },
  };
}
