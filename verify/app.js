/**
 * Public AI⁴ Verify surface.
 * Presents live read-only lookups and simulated fixtures.
 * Does not verify manifest bytes and does not write records.
 */

export const FINAL_STATUSES = ["verified", "declared", "unavailable", "unsupported", "conflict"];

export const VERIFICATION_BOUNDARY =
  "Verification confirms record declaration, manifest byte integrity, schema, subject binding, issuer-name binding, and owner binding. It does not establish truth, reputation, authorization, safety, endorsement, or endpoint quality.";

export const DOMAIN_ACTIVATION_PENDING = "DOMAIN ACTIVATION PENDING";

const AI4_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai4$/;
const SHA256 = /^[0-9a-f]{64}$/;
const INPUT_ERROR = "Input error. Enter one second-level .ai4 name.";

export function classifyName(input) {
  const name = String(input ?? "").trim().toLowerCase();
  if (!AI4_NAME.test(name)) return { ok: false, message: INPUT_ERROR };
  return { ok: true, name };
}

function httpsUri(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

function text(value) {
  if (value === null || value === undefined || value === "") return "unavailable";
  return String(value);
}

function esc(value) {
  return text(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function copyable(value) {
  if (value === "unavailable" || value === "not checked" || value === "none") return false;
  return value.startsWith("0x") || SHA256.test(value) || value.startsWith("https://") || value.length > 20;
}

function row(label, value) {
  const shown = text(value);
  const copy = copyable(shown)
    ? `<button type="button" class="copy" data-copy="${esc(shown)}">Copy</button>`
    : "";
  return `<div class="row"><dt>${esc(label)}</dt><dd><code>${esc(shown)}</code>${copy}</dd></div>`;
}

function notesList(notes) {
  if (!notes || notes.length === 0) return "";
  return `<ul class="notes">${notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>`;
}

const HEADLINES = {
  verified: "VERIFIED",
  declared: "DECLARED",
  unavailable: "UNAVAILABLE",
  unsupported: "UNSUPPORTED",
  conflict: "CONFLICT",
};

function headlineText(view) {
  if (view.uiCopy === DOMAIN_ACTIVATION_PENDING) return DOMAIN_ACTIVATION_PENDING;
  return HEADLINES[view.finalStatus] || String(view.finalStatus);
}

function statusCard(view) {
  const headline = headlineText(view);
  const activationNote =
    view.uiCopy === DOMAIN_ACTIVATION_PENDING
      ? `<p class="status-note">UI copy only. This is not a protocol status. No ai4.proof records are present. Missing proof is not a verification.</p>`
      : "";
  return `<article class="status-card">
    <h2>Status</h2>
    <p class="headline status-${esc(view.finalStatus)}" data-headline="${esc(headline)}">${esc(headline)}</p>
    <p class="protocol-status" data-protocol-status="${esc(view.finalStatus)}">Protocol status: ${esc(view.finalStatus)}</p>
    ${activationNote}
    ${notesList(view.notes)}
  </article>`;
}

function evidence(view) {
  const identity = view.identity;
  const proof = view.proofRecords;
  const manifest = view.manifest;
  const binding = view.binding;
  return `${statusCard(view)}
    <section>
      <h2>Identity</h2>
      <dl>
        ${row("Normalized name", identity.normalizedName)}
        ${row("Chain", identity.chain)}
        ${row("Registry", identity.registry)}
        ${row("Token ID", identity.tokenId)}
        ${row("Namehash", identity.namehash)}
        ${row("Current owner", identity.owner)}
        ${row("Resolver", identity.resolver)}
      </dl>
    </section>
    <section>
      <h2>Proof Records</h2>
      <dl>
        ${row("ai4.proof", proof["ai4.proof"])}
        ${row("ai4.proof.sha256", proof["ai4.proof.sha256"])}
      </dl>
    </section>
    <section>
      <h2>Manifest</h2>
      <dl>
        ${row("Fetch status", manifest.fetchStatus)}
        ${row("Declared SHA-256", manifest.declaredSha256)}
        ${row("Computed SHA-256", manifest.computedSha256)}
        ${row("Schema version", manifest.schemaVersion)}
        ${row("Subject name", manifest.subjectName)}
        ${row("Final URL", manifest.finalUrl)}
      </dl>
    </section>
    <section>
      <h2>Binding</h2>
      <dl>
        ${row("Subject match", binding.subjectMatch)}
        ${row("Issuer name match", binding.issuerNameMatch)}
        ${row("Issuer owner match", binding.issuerOwnerMatch)}
        ${row("Domain binding status", binding.domainBindingStatus)}
      </dl>
    </section>
    <section class="identity-binding">
      <h2>Identity Binding</h2>
      <p class="binding-status">ERC-8004 binding status: ${esc(view.identityBinding)}</p>
      <p>${esc(view.identityBindingNote)}</p>
    </section>
    <section class="boundary">
      <h2>Verification Boundary</h2>
      <p>${esc(view.boundary)}</p>
    </section>`;
}

function emptyIdentity() {
  return {
    normalizedName: "unavailable",
    chain: "unavailable",
    registry: "unavailable",
    tokenId: "unavailable",
    namehash: "unavailable",
    owner: "unavailable",
    resolver: "unavailable",
  };
}

function deriveRecordStatus(lookup) {
  if (!lookup.found || lookup.proofRead !== "ok") return "unavailable";
  const proof = lookup.proofRecords?.["ai4.proof"] ?? null;
  const digest = lookup.proofRecords?.["ai4.proof.sha256"] ?? null;
  if (!proof && !digest) return "unavailable";
  if (!proof || !digest || !httpsUri(proof) || !SHA256.test(digest)) return "conflict";
  return "declared";
}

export function presentLive(lookup) {
  if (!lookup || lookup.context === "fixture" || lookup.label === "SIMULATED / NOT ON-CHAIN") {
    throw new Error("Simulated fixture cannot be presented as a live result.");
  }
  if (lookup.context !== "live") throw new Error("Live lookup is required.");
  const finalStatus = deriveRecordStatus(lookup);
  if (finalStatus === "verified") {
    throw new Error("Live record presence cannot be verified on this surface.");
  }
  const proof = lookup.proofRecords ?? {};
  const absent =
    lookup.found === true &&
    lookup.proofRead === "ok" &&
    !proof["ai4.proof"] &&
    !proof["ai4.proof.sha256"];
  const uiCopy = absent && lookup.name === "architect.ai4" ? DOMAIN_ACTIVATION_PENDING : null;
  const identity = lookup.identity
    ? {
        normalizedName: text(lookup.identity.normalizedName),
        chain: text(lookup.identity.chain),
        registry: text(lookup.identity.registry),
        tokenId: text(lookup.identity.tokenId),
        namehash: text(lookup.identity.namehash),
        owner: text(lookup.identity.owner),
        resolver: text(lookup.identity.resolver),
      }
    : emptyIdentity();
  const digest = proof["ai4.proof.sha256"] ?? null;
  return {
    context: "live",
    finalStatus,
    status: finalStatus,
    uiCopy,
    panelLabel: null,
    simulationLabel: null,
    name: text(lookup.name),
    verifierConnected: false,
    identity,
    proofRecords: {
      "ai4.proof": text(proof["ai4.proof"]),
      "ai4.proof.sha256": text(digest),
    },
    manifest: {
      fetchStatus: lookup.proofRead === "failed" ? "transport failed" : "not fetched",
      declaredSha256: text(digest),
      computedSha256: "unavailable",
      schemaVersion: "unavailable",
      subjectName: "unavailable",
      finalUrl: "unavailable",
    },
    binding: {
      subjectMatch: "not checked",
      issuerNameMatch: "not checked",
      issuerOwnerMatch: "not checked",
      domainBindingStatus: finalStatus,
    },
    identityBinding: text(lookup.identityBinding),
    identityBindingNote: "ERC-8004 binding is separate from proof binding.",
    boundary: VERIFICATION_BOUNDARY,
    productionUrl: null,
    productionSha256: null,
    productionNote: null,
    notes: Array.isArray(lookup.notes) ? lookup.notes.map((note) => String(note)) : [],
  };
}

function mappedIdentity(fixture) {
  const identity = fixture.identity ?? {};
  return {
    normalizedName: text(identity.normalized_name ?? identity.normalizedName),
    chain: text(identity.chain),
    registry: text(identity.registry),
    tokenId: text(identity.token_id ?? identity.tokenId),
    namehash: text(identity.namehash),
    owner: text(identity.current_owner ?? identity.owner),
    resolver: text(identity.resolver),
  };
}

export function presentFixture(fixture) {
  if (!fixture || fixture.context !== "fixture" || fixture.label !== "SIMULATED / NOT ON-CHAIN") {
    throw new Error("Fixture must be labeled SIMULATED / NOT ON-CHAIN.");
  }
  if (!FINAL_STATUSES.includes(fixture.status)) {
    throw new Error("Fixture status is not a known final status.");
  }
  const proof = fixture.proof_records ?? {};
  const manifest = fixture.manifest ?? {};
  const binding = fixture.binding ?? {};
  const identityBinding = fixture.identity_binding ?? {};
  const domainStatus = text(binding.domain_binding_status ?? binding.domainBindingStatus);
  if (!FINAL_STATUSES.includes(domainStatus)) {
    throw new Error("Fixture domain binding status is not a known final status.");
  }
  return {
    context: "fixture",
    finalStatus: fixture.status,
    status: fixture.status,
    uiCopy: null,
    panelLabel: fixture.panel ? String(fixture.panel) : null,
    simulationLabel: "SIMULATED / NOT ON-CHAIN",
    name: text(fixture.name),
    verifierConnected: false,
    identity: mappedIdentity(fixture),
    proofRecords: {
      "ai4.proof": text(proof["ai4.proof"]),
      "ai4.proof.sha256": text(proof["ai4.proof.sha256"]),
    },
    manifest: {
      fetchStatus: text(manifest.fetch_status ?? manifest.fetchStatus),
      declaredSha256: text(manifest.declared_sha256 ?? manifest.declaredSha256),
      computedSha256: text(manifest.computed_sha256 ?? manifest.computedSha256),
      schemaVersion: text(manifest.schema_version ?? manifest.schemaVersion),
      subjectName: text(manifest.subject_name ?? manifest.subjectName),
      finalUrl: text(manifest.final_url ?? manifest.finalUrl),
    },
    binding: {
      subjectMatch: text(binding.subject_match ?? binding.subjectMatch),
      issuerNameMatch: text(binding.issuer_name_match ?? binding.issuerNameMatch),
      issuerOwnerMatch: text(binding.issuer_owner_match ?? binding.issuerOwnerMatch),
      domainBindingStatus: domainStatus,
    },
    identityBinding: text(identityBinding.status),
    identityBindingNote: text(
      identityBinding.note ?? "ERC-8004 binding is separate from proof binding.",
    ),
    boundary: VERIFICATION_BOUNDARY,
    productionUrl: fixture.production_manifest_url ? String(fixture.production_manifest_url) : null,
    productionSha256: fixture.production_manifest_sha256 ? String(fixture.production_manifest_sha256) : null,
    productionNote: fixture.production_note ? String(fixture.production_note) : null,
    notes: Array.isArray(fixture.notes) ? fixture.notes.map((note) => String(note)) : [],
  };
}

function protocolStatus(body) {
  const nested = body.proof_manifest && body.proof_manifest.status;
  if (typeof nested === "string" && FINAL_STATUSES.includes(nested)) return nested;
  return null;
}

function recordsAbsent(manifest) {
  const uri = manifest.uri;
  const digest = manifest.declared_sha256;
  const empty = (value) => value === null || value === undefined || value === "";
  return empty(uri) && empty(digest);
}

function viewFromProtocol(body, status) {
  const manifest = body.proof_manifest ?? {};
  const domain = body.domain_binding ?? {};
  const name = text(body.name);
  const subject = text(manifest.subject_name);
  const domainStatus = FINAL_STATUSES.includes(domain.status) ? domain.status : status;
  const activation =
    status === "unavailable" && name === "architect.ai4" && recordsAbsent(manifest)
      ? DOMAIN_ACTIVATION_PENDING
      : null;
  const fetchStatus = manifest.final_url
    ? "fetched"
    : status === "unavailable" && manifest.uri
      ? "transport failed"
      : "not fetched";
  return {
    context: "live",
    finalStatus: status,
    status,
    uiCopy: activation,
    panelLabel: null,
    simulationLabel: null,
    name,
    verifierConnected: true,
    identity: identityFromDisplay(body, name, domain),
    proofRecords: {
      "ai4.proof": text(manifest.uri),
      "ai4.proof.sha256": text(manifest.declared_sha256),
    },
    manifest: {
      fetchStatus,
      declaredSha256: text(manifest.declared_sha256),
      computedSha256: text(manifest.computed_sha256),
      schemaVersion: text(manifest.schema_version),
      subjectName: subject,
      finalUrl: text(manifest.final_url),
    },
    binding: {
      subjectMatch: "not separately reported",
      issuerNameMatch: "not separately reported",
      issuerOwnerMatch: "not separately reported",
      domainBindingStatus: domainStatus,
    },
    identityBinding: text(identityBindingFromDisplay(body)),
    identityBindingNote: "ERC-8004 binding is separate from proof binding.",
    boundary: VERIFICATION_BOUNDARY,
    productionUrl: null,
    productionSha256: null,
    productionNote: null,
    notes: [
      ...(Array.isArray(body.notes) ? body.notes.map((note) => String(note)) : []),
      ...displayWarnings(body),
    ],
  };
}

function identityDisplay(body) {
  const display = body && body.identity_display;
  if (!display || typeof display !== "object") return null;
  return display;
}

function displayWarnings(body) {
  const display = identityDisplay(body);
  if (!display || !Array.isArray(display.warnings)) return [];
  return display.warnings.map((note) => String(note));
}

function filled(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}

function identityFromDisplay(body, name, domain) {
  const display = identityDisplay(body);
  const usable = display && display.failed !== true ? display : null;
  return {
    normalizedName: filled(usable && usable.normalizedName, name),
    chain: filled(usable && usable.chain, "unavailable"),
    registry: filled(usable && usable.registry, "unavailable"),
    tokenId: filled(usable && usable.tokenId, "unavailable"),
    namehash: usable && usable.namehashDisagreement ? "disagreement" : filled(usable && usable.namehash, text(domain.namehash)),
    owner: usable && usable.ownerDisagreement ? "disagreement" : filled(usable && usable.owner, text(domain.owner)),
    resolver: filled(usable && usable.resolver, "unavailable"),
  };
}

function identityBindingFromDisplay(body) {
  if (body && body.identity_binding !== undefined && body.identity_binding !== null && String(body.identity_binding) !== "") {
    return body.identity_binding;
  }
  const display = identityDisplay(body);
  if (display && display.failed !== true && display.identityBinding) return display.identityBinding;
  return body && body.identity_binding;
}

export function presentProtocolFixture(envelope) {
  if (!envelope || envelope.context !== "fixture" || envelope.label !== "SIMULATED / NOT ON-CHAIN") {
    throw new Error("Fixture must be labeled SIMULATED / NOT ON-CHAIN.");
  }
  const protocol = envelope.protocol;
  const status = protocolStatus(protocol ?? {});
  if (!status) throw new Error("Verifier protocol status missing.");
  const view = viewFromProtocol(protocol, status);
  return {
    ...view,
    context: "fixture",
    uiCopy: null,
    panelLabel: envelope.panel ? String(envelope.panel) : "FIXTURE VERIFICATION",
    simulationLabel: "SIMULATED / NOT ON-CHAIN",
    verifierConnected: true,
    productionUrl: envelope.production_manifest_url ? String(envelope.production_manifest_url) : null,
    productionSha256: envelope.production_manifest_sha256 ? String(envelope.production_manifest_sha256) : null,
    productionNote: envelope.production_note ? String(envelope.production_note) : null,
    notes: [
      "SIMULATED / NOT ON-CHAIN. This result is not live domain verification.",
      ...(Array.isArray(envelope.notes) ? envelope.notes.map((note) => String(note)) : []),
      ...view.notes,
    ],
  };
}

export function interpretHttp(httpStatus, body) {
  if (body && (body.context === "fixture" || body.label === "SIMULATED / NOT ON-CHAIN")) {
    return { kind: "rejected", message: "Simulated fixture ignored on the live path." };
  }
  if (body && body.error === "invalid_input") {
    return { kind: "input_error", message: text(body.message) === "unavailable" ? INPUT_ERROR : String(body.message) };
  }
  if (httpStatus === 400 && body && body.error) {
    return { kind: "input_error", message: body.message ? String(body.message) : INPUT_ERROR };
  }
  const fromProtocol = body && body.proof_manifest ? protocolStatus(body) : null;
  if (fromProtocol) return { kind: "live", view: viewFromProtocol(body, fromProtocol) };
  if (body && body.context === "live" && FINAL_STATUSES.includes(body.status)) {
    const status = body.status;
    if (status === "verified" && body.verifierConnected !== true) {
      return {
        kind: "live",
        view: {
          ...body,
          finalStatus: "unavailable",
          status: "unavailable",
          uiCopy: null,
          verifierConnected: false,
          notes: [
            ...(Array.isArray(body.notes) ? body.notes : []),
            "Refusing to mark the live result verified without a connected verifier.",
          ],
        },
      };
    }
    return { kind: "live", view: { ...body, finalStatus: status, status } };
  }
  if (httpStatus === 404 || (body && body.error === "not_found")) {
    return { kind: "route_error", message: "Unknown route." };
  }
  return {
    kind: "live",
    view: presentLive({
      context: "live",
      verifierConnected: false,
      name: "unavailable",
      found: false,
      proofRead: "failed",
      proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
      identity: null,
      identityBinding: "unavailable",
      notes: ["Live lookup is unavailable. No verifier is connected."],
    }),
  };
}

export function renderLive(view) {
  if (
    view &&
    (view.context === "fixture" ||
      view.simulationLabel ||
      view.panelLabel === "PREPARED MANIFEST" ||
      view.panelLabel === "FIXTURE VERIFICATION" ||
      view.productionUrl ||
      view.productionSha256)
  ) {
    throw new Error("Simulated panel cannot render in the live result.");
  }
  if (!view || view.context !== "live") throw new Error("Live render requires a live view.");
  return `<div class="surface live-surface" data-context="live">${evidence(view)}</div>`;
}

export function renderFixture(view) {
  if (!view || view.context !== "fixture" || view.simulationLabel !== "SIMULATED / NOT ON-CHAIN") {
    throw new Error("Fixture render requires a simulated view.");
  }
  const banner = view.panelLabel ? `<p class="banner">${esc(view.panelLabel)}</p>` : "";
  const production = [];
  if (view.productionUrl) {
    production.push(`<div class="row"><dt>Production manifest URL</dt><dd><code>${esc(view.productionUrl)}</code><button type="button" class="copy" data-copy="${esc(view.productionUrl)}">Copy</button></dd></div>`);
  }
  if (view.productionSha256) {
    production.push(`<div class="row"><dt>Published manifest SHA-256</dt><dd><code>${esc(view.productionSha256)}</code><button type="button" class="copy" data-copy="${esc(view.productionSha256)}">Copy</button></dd></div>`);
  }
  const productionBlock =
    production.length > 0
      ? `<section class="production"><h2>Production reference</h2><dl>${production.join("")}</dl>${view.productionNote ? `<p>${esc(view.productionNote)}</p>` : ""}</section>`
      : "";
  return `<div class="surface sim-surface" data-context="fixture">
    ${banner}
    <p class="banner">SIMULATED / NOT ON-CHAIN</p>
    <p class="sim-note">This panel is separate from the live result. A verified status here does not verify the live name. Not backed by live UNS records. This is not live domain verification.</p>
    ${productionBlock}
    ${evidence(view)}
  </div>`;
}

export function paint(liveEl, fixtureEl, liveView, fixtureView) {
  liveEl.innerHTML = renderLive(liveView);
  fixtureEl.innerHTML = renderFixture(fixtureView);
}

function wireCopy(root) {
  root.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-copy]");
    if (!(button instanceof HTMLButtonElement)) return;
    const value = button.getAttribute("data-copy") ?? "";
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      button.textContent = "Copy";
    }, 1600);
  });
}

async function loadSimBlock(path) {
  const response = await fetch(path);
  const body = await response.json();
  return renderFixture(presentProtocolFixture(body));
}

async function loadPrepared(target) {
  const paths = ["/api/sim/verified-fixture", "/api/sim/production-manifest"];
  const blocks = await Promise.all(
    paths.map(async (path) => {
      try {
        return await loadSimBlock(path);
      } catch {
        return '<div class="surface sim-surface" data-context="fixture"><p class="banner">SIMULATED / NOT ON-CHAIN</p><p>This simulation did not run, so it is not verified.</p></div>';
      }
    }),
  );
  target.innerHTML = blocks.join("");
}

function start() {
  const form = document.querySelector("#verify-form");
  const input = document.querySelector("#ai4-name");
  const errorEl = document.querySelector("#input-error");
  const live = document.querySelector("#live-result");
  const prepared = document.querySelector("#prepared-result");
  if (!(form instanceof HTMLFormElement) || !(input instanceof HTMLInputElement) || !errorEl || !live || !prepared) {
    return;
  }
  wireCopy(document);
  void loadPrepared(prepared);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const classified = classifyName(input.value);
    if (!classified.ok) {
      errorEl.textContent = classified.message;
      return;
    }
    errorEl.textContent = "";
    live.innerHTML = '<p class="pending">Reading live records.</p>';
    try {
      const response = await fetch(`/api/verify/${encodeURIComponent(classified.name)}`);
      const body = await response.json().catch(() => null);
      const outcome = interpretHttp(response.status, body);
      if (outcome.kind === "input_error") {
        errorEl.textContent = outcome.message;
        live.innerHTML = '<p class="pending">No live result. Fix the name and try again.</p>';
        return;
      }
      if (outcome.kind === "route_error" || outcome.kind === "rejected") {
        live.innerHTML = renderLive(
          presentLive({
            context: "live",
            name: classified.name,
            found: false,
            proofRead: "failed",
            proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
            identity: null,
            identityBinding: "unavailable",
            notes: [outcome.message],
          }),
        );
        return;
      }
      live.innerHTML = renderLive(outcome.view);
    } catch {
      live.innerHTML = renderLive(
        presentLive({
          context: "live",
          name: classified.name,
          found: false,
          proofRead: "failed",
          proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
          identity: null,
          identityBinding: "unavailable",
          notes: ["Live lookup is unavailable. No verifier is connected."],
        }),
      );
    }
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}
