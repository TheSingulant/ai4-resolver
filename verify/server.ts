/**
 * Local static host and read-only lookup API for the Verify page.
 * Binds to loopback only. Does not deploy and does not write records.
 */

import { createServer, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyName, presentLive } from "./app.js";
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

export async function dispatch(
  method: string,
  rawUrl: string,
  options: { rpcUrl?: string | null } = {},
): Promise<{ status: number; body: unknown }> {
  const url = new URL(rawUrl, "http://127.0.0.1");
  if (method !== "GET" && method !== "HEAD") {
    return { status: 404, body: { error: "not_found", message: "Unknown route." } };
  }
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

  const upstream = process.env.AI4_VERIFIER_URL?.trim();
  if (upstream) {
    const endpoint = `${upstream.replace(/\/$/, "")}/verify/${encodeURIComponent(classified.name)}`;
    const response = await fetch(endpoint, { redirect: "manual" });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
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

export function createVerifyServer() {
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
      const result = await dispatch(method, req.url ?? "/", {});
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

