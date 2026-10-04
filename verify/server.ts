/**
 * Local static host and read-only lookup API for the Verify page.
 * Binds to loopback only. Does not deploy and does not write records.
 */

import { createServer, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyName, presentLive } from "./app.js";
import { enrichVerifierBody } from "./enrich.js";
import { isSimCase, runInjectedCase } from "./injected-verifier.js";
import { LookupError, lookupName } from "./lookup.js";

const root = path.dirname(fileURLToPath(import.meta.url));

const STATIC_FILES = new Set([
  "index.html",
  "app.js",
  "styles.css",
  "states.md",
  "fixtures/architect.prepared.json",
  "fixtures/subject-mismatch.json",
  "fixtures/owner-mismatch.json",
  "fixtures/unsupported-schema.json",
  "fixtures/unavailable-transport.json",
]);

function contentType(rel: string): string {
  if (rel.endsWith(".html")) return "text/html; charset=utf-8";
  if (rel.endsWith(".css")) return "text/css; charset=utf-8";
  if (rel.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (rel.endsWith(".json")) return "application/json; charset=utf-8";
  if (rel.endsWith(".md")) return "text/markdown; charset=utf-8";
  return "application/octet-stream";
}

function staticRel(pathname: string): string | null {
  if (pathname === "/verify" || pathname === "/verify/" || pathname === "/verify/index.html") return "index.html";
  if (!pathname.startsWith("/verify/")) return null;
  const rel = pathname.slice("/verify/".length);
  if (!STATIC_FILES.has(rel) || rel.includes("..")) return null;
  return rel;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function withIdentityDisplay(
  name: string,
  body: unknown,
  options: { rpcUrl?: string | null },
): Promise<unknown> {
  if (!body || typeof body !== "object" || !("proof_manifest" in body)) return body;
  let lookup = null;
  let lookupFailed = false;
  try {
    lookup = await lookupName(name, {
      rpcUrl: options.rpcUrl ?? process.env.POLYGON_RPC_URL ?? null,
    });
  } catch {
    lookupFailed = true;
  }
  try {
    return enrichVerifierBody(body, lookup, lookupFailed);
  } catch {
    return body;
  }
}

function verifierUrl(options: { verifierUrl?: string | null }): string | null {
  if (options.verifierUrl !== undefined) {
    const trimmed = options.verifierUrl?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  }
  const fromEnv = process.env.AI4_VERIFIER_URL?.trim() ?? "";
  return fromEnv.length > 0 ? fromEnv : null;
}

async function dispatchSimulation(id: string): Promise<{ status: number; body: unknown }> {
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    return { status: 404, body: { error: "not_found", message: "Unknown route." } };
  }
  if (!isSimCase(decoded)) {
    return { status: 404, body: { error: "not_found", message: "Unknown route." } };
  }
  try {
    const result = await runInjectedCase(decoded);
    return {
      status: result.httpStatus,
      body: {
        context: "fixture",
        label: "SIMULATED / NOT ON-CHAIN",
        panel: result.panel,
        name: result.name,
        verifier_http_status: result.httpStatus,
        protocol: result.body,
        production_manifest_url: result.productionUrl,
        production_manifest_sha256: result.productionSha,
        production_note: result.productionNote,
        notes: result.notes,
      },
    };
  } catch {
    return { status: 422, body: { error: "simulation_failed", message: "Simulation did not run." } };
  }
}

export async function dispatch(
  method: string,
  rawUrl: string,
  options: { rpcUrl?: string | null; verifierUrl?: string | null } = {},
): Promise<{ status: number; body: unknown }> {
  const url = new URL(rawUrl, "http://127.0.0.1");
  if (method !== "GET" && method !== "HEAD") {
    return { status: 404, body: { error: "not_found", message: "Unknown route." } };
  }
  const simMatch = /^\/api\/sim\/([^/]+)$/.exec(url.pathname);
  if (simMatch) return dispatchSimulation(simMatch[1] ?? "");
  if (url.pathname === "/api/verify" || url.pathname === "/api/verify/") {
    return {
      status: 400,
      body: { error: "invalid_input", message: "Input error. Enter one second-level .ai4 name." },
    };
  }
  const match = /^\/api\/verify\/([^/]+)$/.exec(url.pathname);
  if (!match) {
    if (staticRel(url.pathname)) return { status: 200, body: { ok: true, file: staticRel(url.pathname) } };
    return { status: 404, body: { error: "not_found", message: "Unknown route." } };
  }

  let decoded = match[1] ?? "";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return {
      status: 400,
      body: { error: "invalid_input", message: "Input error. Enter one second-level .ai4 name." },
    };
  }
  const classified = classifyName(decoded);
  if (!classified.ok) {
    return { status: 400, body: { error: "invalid_input", message: classified.message } };
  }

  const upstream = verifierUrl(options);
  if (upstream) {
    const endpoint = `${upstream.replace(/\/$/, "")}/verify/${encodeURIComponent(classified.name)}`;
    try {
      const response = await fetch(endpoint, { redirect: "manual" });
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, body: await withIdentityDisplay(classified.name, body, options) };
    } catch {
      const view = presentLive({
        context: "live",
        name: classified.name,
        found: false,
        proofRead: "failed",
        proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
        identity: null,
        identityBinding: "unavailable",
        notes: ["Verifier is not reachable. No proof status was returned."],
      });
      return { status: 422, body: view };
    }
  }

  try {
    const lookup = await lookupName(classified.name, {
      rpcUrl: options.rpcUrl ?? process.env.POLYGON_RPC_URL ?? null,
    });
    const view = presentLive(lookup);
    return { status: view.finalStatus === "verified" ? 200 : 422, body: view };
  } catch (error) {
    if (error instanceof LookupError && error.code === "invalid_input") {
      return { status: 400, body: { error: "invalid_input", message: error.message } };
    }
    const view = presentLive({
      context: "live",
      name: classified.name,
      found: false,
      proofRead: "failed",
      proofRecords: { "ai4.proof": null, "ai4.proof.sha256": null },
      identity: null,
      identityBinding: "unavailable",
      notes: ["Live lookup is unavailable. No verifier is connected."],
    });
    return { status: 422, body: view };
  }
}

export function createVerifyServer(options: { verifierUrl?: string | null; rpcUrl?: string | null } = {}) {
  const boundVerifierUrl = options.verifierUrl !== undefined ? options.verifierUrl : process.env.AI4_VERIFIER_URL ?? null;
  return createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/") {
      res.writeHead(302, { location: "/verify/" });
      res.end();
      return;
    }
    if (url.pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const result = await dispatch(method, req.url ?? "/", {
        verifierUrl: boundVerifierUrl,
        rpcUrl: options.rpcUrl,
      });
      sendJson(res, result.status, result.body);
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 404, { error: "not_found", message: "Unknown route." });
      return;
    }
    const rel = staticRel(url.pathname);
    if (!rel) {
      sendJson(res, 404, { error: "not_found", message: "Unknown route." });
      return;
    }
    try {
      const full = path.resolve(root, rel);
      if (!full.startsWith(root + path.sep)) {
        sendJson(res, 404, { error: "not_found", message: "Unknown route." });
        return;
      }
      const data = await readFile(full);
      res.writeHead(200, { "content-type": contentType(rel), "cache-control": "no-store" });
      res.end(method === "HEAD" ? undefined : data);
    } catch {
      sendJson(res, 404, { error: "not_found", message: "Unknown route." });
    }
  });
}

