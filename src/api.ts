import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ResolveError, resolveAgent, type ResolveOptions } from "./resolve.js";
import {
  DEFAULT_ALLOWED_ORIGIN,
  DEFAULT_MAX_CONCURRENT_VERIFY,
  DEFAULT_MAX_VERIFY_MS,
  PACKAGE_VERSION,
  versionToken,
  type VerifierRuntime,
} from "./runtime-config.js";
import { normalizeAi4Name } from "./uns.js";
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

export interface VerifyLogEvent {
  timestamp: string;
  name: string;
  http_status: number;
  proof_status: string | null;
  latency_ms: number;
  transport_failure: "timeout" | "transport" | "http" | null;
  version: string;
}

export interface VerifierRuntimeInput {
  buildVersion?: string;
  buildCommit?: string | null;
  buildTime?: string | null;
  versionHeader?: string;
  maxConcurrentVerify?: number;
  maxVerifyMs?: number;
  allowedOrigin?: string;
  configValid?: boolean;
  logger?: (event: VerifyLogEvent) => void;
}

export interface VerificationServer extends Server {
  drain(): void;
  activeVerifications(): number;
  isDraining(): boolean;
}

const PROOF_NOTES = [
  "Domain binding verifies the UNS name/record/manifest relationship only.",
  "It is not a truth, trust, safety, or authorization verdict.",
];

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
    notes: [...PROOF_NOTES],
  };
}

export function classifyProofTransport(view: VerificationResponse): "transport" | "http" | null {
  const manifest = view.proof_manifest;
  if (manifest.status !== "unavailable") return null;
  if (manifest.uri && manifest.final_url) return "http";
  if (manifest.uri && manifest.declared_sha256 && !manifest.final_url) return "transport";
  return null;
}

export async function verifyName(name: string, options: ResolveOptions = {}): Promise<VerificationResponse> {
  return verificationView(await resolveAgent(name, options));
}

function unavailableVerification(name: string): VerificationResponse {
  return {
    ok: false,
    name,
    domain_binding: {
      status: "unavailable",
      rule: "ai4-proof-domain-v0.1",
      namehash: null,
      owner: null,
      record_keys: ["ai4.proof", "ai4.proof.sha256"],
    },
    proof_manifest: {
      status: "unavailable",
      uri: null,
      final_url: null,
      declared_sha256: null,
      computed_sha256: null,
      schema_version: null,
      subject_name: null,
    },
    identity_binding: "unavailable",
    overall: "name_only",
    notes: [...PROOF_NOTES],
  };
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) return fallback;
  return value;
}

function resolveRuntime(input: VerifierRuntimeInput | VerifierRuntime = {}): {
  runtime: VerifierRuntime;
  logger: (event: VerifyLogEvent) => void;
} {
  const buildVersion = input.buildVersion ?? PACKAGE_VERSION;
  const buildCommit = input.buildCommit ?? null;
  const runtime: VerifierRuntime = {
    buildVersion,
    buildCommit,
    buildTime: input.buildTime ?? null,
    versionHeader: input.versionHeader ?? versionToken(buildVersion, buildCommit),
    maxConcurrentVerify: positiveInt(input.maxConcurrentVerify, DEFAULT_MAX_CONCURRENT_VERIFY),
    maxVerifyMs: positiveInt(input.maxVerifyMs, DEFAULT_MAX_VERIFY_MS),
    allowedOrigin: input.allowedOrigin ?? DEFAULT_ALLOWED_ORIGIN,
    configValid: input.configValid !== false,
  };
  const logger = "logger" in input && input.logger ? input.logger : defaultLogger;
  return { runtime, logger };
}

function defaultLogger(event: VerifyLogEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function originValue(header: string | string[] | undefined): string | undefined {
  if (Array.isArray(header)) return undefined;
  return header;
}

function corsHeaders(originHeader: string | string[] | undefined, allowedOrigin: string): Record<string, string> {
  const headers: Record<string, string> = { vary: "Origin" };
  const origin = originValue(originHeader);
  if (origin && origin === allowedOrigin) {
    headers["access-control-allow-origin"] = allowedOrigin;
    headers["access-control-allow-methods"] = "GET, HEAD, OPTIONS";
  }
  return headers;
}

interface BudgetResult<T> {
  timedOut: boolean;
  value?: T;
  error?: unknown;
  /** Fulfills when the verification task settles, including after a timeout response. */
  done: Promise<void>;
}

async function runWithBudget<T>(
  budgetMs: number,
  parent: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<BudgetResult<T>> {
  if (parent?.aborted) return { timedOut: true, done: Promise.resolve() };
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, budgetMs);
  });
  const task = work(signal).then(
    (value) => ({ kind: "value" as const, value }),
    (error) => ({ kind: "error" as const, error }),
  );
  const done = task.then(
    () => undefined,
    () => undefined,
  );
  try {
    const winner = await Promise.race([task, timeout]);
    if (winner === "timeout") return { timedOut: true, done };
    if (winner.kind === "error") {
      if (controller.signal.aborted || parent?.aborted) return { timedOut: true, done };
      if (winner.error instanceof ResolveError && winner.error.code === "verify_budget") {
        return { timedOut: true, done };
      }
      return { timedOut: false, error: winner.error, done };
    }
    return { timedOut: false, value: winner.value, done };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createVerificationServer(
  options: ResolveOptions = {},
  runtimeInput: VerifierRuntimeInput | VerifierRuntime = {},
): VerificationServer {
  const { runtime, logger } = resolveRuntime(runtimeInput);
  let draining = false;
  let active = 0;

  const writeJson = (
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): void => {
    if (res.writableEnded || res.destroyed) return;
    const payload = JSON.stringify(body, null, 2);
    const headers: Record<string, string | number> = {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(payload),
      "cache-control": "no-store",
      "x-ai4-verifier-version": runtime.versionHeader,
      ...corsHeaders(req.headers.origin, runtime.allowedOrigin),
      ...extra,
    };
    res.writeHead(status, headers);
    if (req.method === "HEAD") res.end();
    else res.end(payload);
  };

  const logVerify = (
    name: string,
    status: number,
    started: number,
    proofStatus: string | null,
    transport: VerifyLogEvent["transport_failure"],
  ): void => {
    try {
      logger({
        timestamp: new Date().toISOString(),
        name,
        http_status: status,
        proof_status: proofStatus,
        latency_ms: Date.now() - started,
        transport_failure: transport,
        version: runtime.versionHeader,
      });
    } catch {
      // A logging failure must not change the protocol response.
    }
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) writeJson(req, res, 400, { error: "verification_failed" });
    });
  }) as VerificationServer;

  server.requestTimeout = runtime.maxVerifyMs + 15_000;
  server.keepAliveTimeout = 1_000;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    if (method === "OPTIONS") {
      const headers = corsHeaders(req.headers.origin, runtime.allowedOrigin);
      headers["x-ai4-verifier-version"] = runtime.versionHeader;
      headers["cache-control"] = "no-store";
      headers.allow = "GET, HEAD, OPTIONS";
      if (headers["access-control-allow-origin"]) {
        headers["access-control-allow-headers"] = "Accept";
        headers["access-control-max-age"] = "600";
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      writeJson(req, res, 405, { error: "method_not_allowed" }, { allow: "GET, HEAD, OPTIONS" });
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") {
      writeJson(req, res, 200, {
        ok: true,
        service: "ai4-domain-resolver",
        version: runtime.buildVersion,
        commit: runtime.buildCommit,
        built_at: runtime.buildTime,
      });
      return;
    }
    if (url.pathname === "/readyz") {
      const ready = runtime.configValid && !draining;
      writeJson(
        req,
        res,
        ready ? 200 : 503,
        {
          ok: ready,
          service: "ai4-domain-resolver",
          status: !runtime.configValid ? "config_invalid" : draining ? "draining" : "ready",
        },
      );
      return;
    }

    // Both routes use the same bounded, read-only resolver and concurrency controls.
    const match = /^\/(verify|profile)\/([^/]+)$/.exec(url.pathname);
    if (!match) {
      writeJson(req, res, 404, { error: "not_found", routes: ["/healthz", "/readyz", "/verify/{name.ai4}", "/profile/{name.ai4}"] });
      return;
    }

    const profileRequest = match[1] === "profile";
    const started = Date.now();
    let rawName = "";
    try {
      rawName = decodeURIComponent(match[2] ?? "");
    } catch {
      logVerify("invalid", 400, started, null, null);
      writeJson(req, res, 400, { error: "verification_failed" });
      return;
    }
    let normalized: string;
    try {
      normalized = normalizeAi4Name(rawName);
    } catch {
      logVerify("invalid", 400, started, null, null);
      writeJson(req, res, 400, { error: "verification_failed" });
      return;
    }

    if (!runtime.configValid || draining) {
      logVerify(normalized, 503, started, null, null);
      writeJson(req, res, 503, { error: draining ? "draining" : "not_ready" });
      return;
    }
    if (active >= runtime.maxConcurrentVerify) {
      logVerify(normalized, 429, started, null, null);
      // No Retry-After: the process cap has no queue and cannot promise when a slot frees.
      writeJson(req, res, 429, { error: "too_many_requests" });
      return;
    }

    active += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active -= 1;
    };
    // Abort the verification when the client goes away before the response is written.
    // ServerResponse "close" fires either after the response finished (writableEnded is
    // then true, so nothing is aborted) or when the connection closed first. A client
    // half-close (FIN after the request) also lands here: http.Server keeps
    // httpAllowHalfOpen false, so Node aborts the request and ends the socket itself,
    // and no response could be delivered. Cancelling in that case is correct.
    const client = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) client.abort();
    };
    res.once("close", onClose);
    const parent = options.signal ? AbortSignal.any([options.signal, client.signal]) : client.signal;
    let outcome: BudgetResult<AgentProfile | VerificationResponse>;
    try {
      outcome = await runWithBudget<AgentProfile | VerificationResponse>(runtime.maxVerifyMs, parent, (signal) =>
        profileRequest
          ? resolveAgent(normalized, { ...options, signal })
          : verifyName(normalized, { ...options, signal }),
      );
    } catch (error) {
      release();
      throw error;
    }
    // The client can receive the timeout now. The slot stays until the task settles.
    void outcome.done.finally(release);
    if (client.signal.aborted) {
      logVerify(normalized, 499, started, null, null);
      return;
    }
    res.removeListener("close", onClose);
    if (outcome.timedOut && profileRequest) {
      logVerify(normalized, 503, started, null, "timeout");
      writeJson(req, res, 503, { error: "lookup_unavailable" });
      return;
    }
    if (outcome.timedOut) {
      const body = unavailableVerification(normalized);
      logVerify(normalized, 422, started, body.proof_manifest.status, "timeout");
      writeJson(req, res, 422, body);
      return;
    }
    if (!outcome.value) {
      const nameNotFound =
        profileRequest && outcome.error instanceof ResolveError && outcome.error.code === "not_found";
      const status = nameNotFound ? 404 : profileRequest ? 503 : 400;
      logVerify(normalized, status, started, null, null);
      writeJson(req, res, status, {
        error: nameNotFound ? "name_not_found" : profileRequest ? "lookup_unavailable" : "verification_failed",
      });
      return;
    }
    if (profileRequest) {
      const profile = outcome.value as AgentProfile;
      // Fixture injection is exclusively for tests and internal demos, never a public live lookup.
      if (profile.simulation || profile.resolution.source === "fixture") {
        logVerify(normalized, 403, started, null, null);
        writeJson(req, res, 403, { error: "simulation_not_live" });
        return;
      }
      logVerify(normalized, 200, started, profile.trust.proof_manifest.status, null);
      writeJson(req, res, 200, {
        ok: profile.resolution.owner_status === "resolved",
        checked_at: new Date().toISOString(),
        profile,
      });
      return;
    }
    const verification = outcome.value as VerificationResponse;
    const status = verification.ok ? 200 : 422;
    logVerify(normalized, status, started, verification.proof_manifest.status, classifyProofTransport(verification));
    writeJson(req, res, status, verification);
  }

  server.drain = () => {
    draining = true;
  };
  server.activeVerifications = () => active;
  server.isDraining = () => draining;
  return server;
}
