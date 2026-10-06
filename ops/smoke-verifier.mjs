#!/usr/bin/env node
/**
 * Local or operator smoke check for a running AI4 verifier.
 * Pass the base URL as the first argument or as AI4_VERIFIER_URL.
 * No credentials are embedded. architect.ai4 does not need to be verified.
 */

const PROOF_STATUSES = new Set(["unavailable", "declared", "verified", "conflict", "unsupported"]);
const base = (process.argv[2] || process.env.AI4_VERIFIER_URL || "").replace(/\/+$/, "");

if (!base) {
  process.stderr.write("usage: node ops/smoke-verifier.mjs <base-url>\n");
  process.stderr.write("or set AI4_VERIFIER_URL\n");
  process.exit(2);
}

function fail(message) {
  process.stderr.write(`smoke failed: ${message}\n`);
  process.exit(1);
}

function assertNoStack(label, body) {
  const text = JSON.stringify(body);
  if (text.includes("\"stack\"") || text.includes("node:internal") || text.includes("AbortError")) {
    fail(`${label} leaked an internal error`);
  }
  if (/\bat\s+\S+:\d+:\d+/.test(text)) fail(`${label} leaked a stack frame`);
}

async function get(path, init) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(90_000),
    redirect: "manual",
  });
  const text = await response.text();
  let body = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { response, body };
}

function expectVersion(response) {
  const header = response.headers.get("x-ai4-verifier-version");
  if (!header || !/^[0-9A-Za-z][0-9A-Za-z._-]*\+[0-9a-z]{7}$/i.test(header)) {
    fail(`missing or invalid X-AI4-Verifier-Version (${header ?? "absent"})`);
  }
  if (header.includes("/") || header.includes("\\")) fail("version header contains a path");
}

const health = await get("/healthz");
if (health.response.status !== 200) fail(`/healthz returned ${health.response.status}`);
expectVersion(health.response);
if (!health.body || health.body.ok !== true || health.body.service !== "ai4-domain-resolver") {
  fail("/healthz body is missing ok or service");
}
if (typeof health.body.version !== "string" || health.body.version.length === 0) fail("/healthz version is missing");
if (!("commit" in health.body) || !("built_at" in health.body)) fail("/healthz metadata is incomplete");
assertNoStack("/healthz", health.body);

const ready = await get("/readyz");
if (ready.response.status !== 200) fail(`/readyz returned ${ready.response.status}`);
expectVersion(ready.response);
if (!ready.body || ready.body.ok !== true) fail("/readyz is not ok");
assertNoStack("/readyz", ready.body);

const invalid = await get("/verify/not-a-name");
if (invalid.response.status !== 400) fail(`/verify/not-a-name returned ${invalid.response.status}`);
expectVersion(invalid.response);
assertNoStack("invalid name", invalid.body);

const ordinary = await get("/verify/ordinary-unchecked.ai4");
if (ordinary.response.status === 200) fail("ordinary name returned HTTP 200");
expectVersion(ordinary.response);
assertNoStack("ordinary name", ordinary.body);
if (ordinary.body && typeof ordinary.body === "object" && ordinary.body.proof_manifest) {
  const status = ordinary.body.proof_manifest.status;
  if (!PROOF_STATUSES.has(status)) fail(`unexpected proof status ${status}`);
  if (status === "verified") fail("ordinary name was verified");
}

process.stdout.write(`smoke ok ${base}\n`);
