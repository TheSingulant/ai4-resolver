import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createVerificationServer, classifyProofTransport, type VerificationServer, type VerifyLogEvent } from "../src/api.js";
import { safeFetchJsonBytes } from "../src/safe-fetch.js";
import { installGracefulShutdown } from "../src/shutdown.js";
import {
  DEFAULT_ALLOWED_ORIGIN,
  DEFAULT_MAX_CONCURRENT_VERIFY,
  DEFAULT_MAX_VERIFY_MS,
  PACKAGE_VERSION,
  loadVerifierConfig,
} from "../src/runtime-config.js";
import type { UnsResolution } from "../src/types.js";
import { unsNamehash } from "../src/uns.js";

const PROOF_STATUSES = ["unavailable", "declared", "verified", "conflict", "unsupported"] as const;
const OWNER = "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D";

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

function found(name: string): UnsResolution {
  const hashed = unsNamehash(name);
  return {
    name,
    tokenId: hashed.decimal,
    namehash: hashed.hex,
    owner: OWNER,
    resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    records: {},
    source: "fixture",
    rpcSource: null,
    found: true,
    notes: [],
  };
}

function signalTarget(): { on(signal: string, listener: () => void): void } {
  return { on() {} };
}

describe("verifier config", () => {
  it("tracks the package version and production defaults", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(PACKAGE_VERSION).toBe(pkg.version);
    const loaded = loadVerifierConfig({});
    expect(loaded.ok).toBe(true);
    expect(loaded.bindable).toBe(true);
    expect(loaded.host).toBe("127.0.0.1");
    expect(loaded.port).toBe(DEFAULT_PORT());
    expect(loaded.runtime.maxConcurrentVerify).toBe(DEFAULT_MAX_CONCURRENT_VERIFY);
    expect(loaded.runtime.maxVerifyMs).toBe(DEFAULT_MAX_VERIFY_MS);
    expect(loaded.runtime.allowedOrigin).toBe(DEFAULT_ALLOWED_ORIGIN);
    expect(loaded.runtime.versionHeader).toBe(`${PACKAGE_VERSION}+unknown`);
    expect(loaded.runtime.buildCommit).toBeNull();
    expect(loaded.runtime.buildTime).toBeNull();
    expect(loaded.pinLog).toBe(false);
    expect(loaded.rpcUrl).toBeNull();
    expect(loaded.udApiKey).toBeNull();
  });

  it("accepts pin debug only for the exact value 1", () => {
    expect(loadVerifierConfig({ AI4_FETCH_PIN_LOG: "1" }).pinLog).toBe(true);
    expect(loadVerifierConfig({ AI4_FETCH_PIN_LOG: "0" }).pinLog).toBe(false);
    const bad = loadVerifierConfig({ AI4_FETCH_PIN_LOG: "yes" });
    expect(bad.ok).toBe(false);
    expect(bad.pinLog).toBe(false);
    expect(bad.errors).toContain("AI4_FETCH_PIN_LOG");
  });

  it("rejects invalid config without copying secret values into errors", () => {
    const secret = "ud-live-secret-value";
    const rpcSecret = "rpc-query-secret-value";
    const loaded = loadVerifierConfig({
      PORT: "nope",
      HOST: "http://bad host",
      POLYGON_RPC_URL: `https://user:pass@rpc.example.invalid/${rpcSecret}`,
      UD_API_KEY: `${secret} tail`,
      AI4_ALLOWED_ORIGIN: "*",
      AI4_BUILD_COMMIT: "../secrets/key",
      AI4_BUILD_TIME: "yesterday",
      AI4_MAX_CONCURRENT_VERIFY: "0",
      AI4_MAX_VERIFY_MS: "fast",
    });
    expect(loaded.ok).toBe(false);
    expect(loaded.bindable).toBe(false);
    const text = loaded.errors.join(",");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(rpcSecret);
    expect(text).not.toContain("pass");
    expect(loaded.rpcUrl).toBeNull();
    expect(loaded.udApiKey).toBeNull();
    expect(loaded.runtime.versionHeader).not.toContain("/");
    expect(loaded.runtime.versionHeader).not.toContain("secrets");
  });

  it("accepts https RPC hosts and plain http only for loopback", () => {
    const secret = "rpc-path-secret";
    expect(loadVerifierConfig({}).rpcUrl).toBeNull();
    expect(loadVerifierConfig({ POLYGON_RPC_URL: "https://polygon-bor-rpc.publicnode.com" }).rpcUrl).toBe(
      "https://polygon-bor-rpc.publicnode.com",
    );
    expect(loadVerifierConfig({ POLYGON_RPC_URL: "http://localhost:8545" }).rpcUrl).toBe("http://localhost:8545");
    expect(loadVerifierConfig({ POLYGON_RPC_URL: "http://127.0.0.1:8545" }).rpcUrl).toBe("http://127.0.0.1:8545");
    expect(loadVerifierConfig({ POLYGON_RPC_URL: "http://[::1]:8545" }).rpcUrl).toBe("http://[::1]:8545");

    for (const raw of [
      "http://rpc.example.invalid",
      "http://10.1.2.3:8545",
      "http://192.168.1.9:8545",
      "http://172.16.0.4",
      `http://169.254.169.254/${secret}`,
    ]) {
      const loaded = loadVerifierConfig({ POLYGON_RPC_URL: raw });
      expect(loaded.ok).toBe(false);
      expect(loaded.rpcUrl).toBeNull();
      expect(loaded.errors).toContain("POLYGON_RPC_URL");
      expect(loaded.errors.join(",")).not.toContain(secret);
      expect(loaded.errors.join(",")).not.toContain("169.254");
    }
  });
});

function DEFAULT_PORT(): number {
  return 8787;
}

describe("verification server runtime", () => {
  it("returns health metadata and a version header without calling a reader", async () => {
    const loaded = loadVerifierConfig({
      AI4_BUILD_VERSION: "0.1.0",
      AI4_BUILD_COMMIT: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
      AI4_BUILD_TIME: "2026-10-06T00:00:00Z",
    });
    let reads = 0;
    const server = createVerificationServer(
      {
        unsReader: async () => {
          reads += 1;
          throw new Error("health must not resolve");
        },
      },
      loaded.runtime,
    );
    const base = await listen(server);
    try {
      const response = await fetch(`${base}/healthz`);
      const body = (await response.json()) as {
        ok: boolean;
        service: string;
        version: string;
        commit: string | null;
        built_at: string | null;
      };
      expect(response.status).toBe(200);
      expect(body).toEqual({
        ok: true,
        service: "ai4-domain-resolver",
        version: "0.1.0",
        commit: "abcdef0123456789abcdef0123456789abcdef01",
        built_at: "2026-10-06T00:00:00Z",
      });
      expect(response.headers.get("x-ai4-verifier-version")).toBe("0.1.0+abcdef0");
      expect(response.headers.get("x-ai4-verifier-version")).not.toContain("/");
      expect(JSON.stringify(body)).not.toContain("POLYGON");
      expect(JSON.stringify(body)).not.toContain("UD_API");
      expect(reads).toBe(0);

      const head = await fetch(`${base}/healthz`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      expect(head.headers.get("x-ai4-verifier-version")).toBe("0.1.0+abcdef0");
    } finally {
      await close(server);
    }
  });

  it("reports ready, then not ready while draining or when config is invalid", async () => {
    const server = createVerificationServer({}, { logger() {} });
    const base = await listen(server);
    try {
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({ ok: true, status: "ready" });
      server.drain();
      const draining = await fetch(`${base}/readyz`);
      expect(draining.status).toBe(503);
      expect(await draining.json()).toMatchObject({ ok: false, status: "draining" });
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
    } finally {
      await close(server);
    }

    const invalid = createVerificationServer({}, { configValid: false, logger() {} });
    const invalidBase = await listen(invalid);
    try {
      const response = await fetch(`${invalidBase}/readyz`);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, status: "config_invalid" });
      expect((await fetch(`${invalidBase}/healthz`)).status).toBe(200);
    } finally {
      await close(invalid);
    }
  });

  it("applies CORS to the allowed origin and omits it for any other origin", async () => {
    const server = createVerificationServer({}, { logger() {} });
    const base = await listen(server);
    try {
      const allowed = await fetch(`${base}/healthz`, { headers: { origin: DEFAULT_ALLOWED_ORIGIN } });
      expect(allowed.headers.get("access-control-allow-origin")).toBe(DEFAULT_ALLOWED_ORIGIN);
      expect(allowed.headers.get("access-control-allow-credentials")).toBeNull();
      expect(allowed.headers.get("vary")).toMatch(/Origin/i);
      expect(allowed.status).toBe(200);

      const wrong = await fetch(`${base}/healthz`, { headers: { origin: "https://evil.example" } });
      expect(wrong.status).toBe(200);
      expect(wrong.headers.get("access-control-allow-origin")).toBeNull();
      expect(wrong.headers.get("vary")).toMatch(/Origin/i);

      const absent = await fetch(`${base}/healthz`);
      expect(absent.status).toBe(200);
      expect(absent.headers.get("access-control-allow-origin")).toBeNull();

      const preflight = await fetch(`${base}/verify/example.ai4`, {
        method: "OPTIONS",
        headers: {
          origin: DEFAULT_ALLOWED_ORIGIN,
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization, content-type",
        },
      });
      expect(preflight.status).toBe(204);
      expect(await preflight.text()).toBe("");
      expect(preflight.headers.get("access-control-allow-origin")).toBe(DEFAULT_ALLOWED_ORIGIN);
      expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, HEAD, OPTIONS");
      expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
      expect((preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase()).not.toContain("authorization");
      expect(preflight.headers.get("x-ai4-verifier-version")).toMatch(/\+/);

      const wrongPreflight = await fetch(`${base}/healthz`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      });
      expect(wrongPreflight.status).toBe(204);
      expect(wrongPreflight.headers.get("access-control-allow-origin")).toBeNull();
      expect(wrongPreflight.headers.get("vary")).toMatch(/Origin/i);
    } finally {
      await close(server);
    }
  });

  it("keeps the existing proof status vocabulary for an ordinary unresolved proof", async () => {
    const logs: VerifyLogEvent[] = [];
    const secret = "ud-live-secret-value";
    const rpcSecret = "rpc-query-secret-value";
    const server = createVerificationServer(
      {
        rpcUrl: `https://rpc.example.invalid/v1/${rpcSecret}?token=${rpcSecret}`,
        udApiKey: secret,
        unsReader: async (name) => found(name),
      },
      { logger: (event) => logs.push(event) },
    );
    const base = await listen(server);
    try {
      const response = await fetch(`${base}/verify/example.ai4`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      const body = (await response.json()) as { proof_manifest?: { status?: string }; notes?: string[] };
      expect(response.status).toBe(422);
      expect(body.proof_manifest?.status).toBe("unavailable");
      expect(PROOF_STATUSES).toContain(body.proof_manifest?.status);
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(body)).not.toContain(rpcSecret);
      expect(JSON.stringify(body)).not.toContain("stack");
      expect(JSON.stringify(body)).not.toContain("Bearer");
      expect(response.headers.get("x-ai4-verifier-version")).toBe(`${PACKAGE_VERSION}+unknown`);
      expect(logs).toHaveLength(1);
      const logged = JSON.stringify(logs);
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain(rpcSecret);
      expect(logged).not.toContain("Bearer");
      expect(logged).not.toContain("authorization");
      expect(logs[0]).toMatchObject({
        name: "example.ai4",
        http_status: 422,
        proof_status: "unavailable",
        transport_failure: null,
      });
    } finally {
      await close(server);
    }
  });

  it("returns 429 with Retry-After once the verification cap is full and still serves health", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const server = createVerificationServer(
      {
        unsReader: async (name) => {
          started();
          await gate;
          return found(name);
        },
      },
      { maxConcurrentVerify: 1, logger() {} },
    );
    const base = await listen(server);
    const first = fetch(`${base}/verify/first.ai4`);
    try {
      await startedPromise;
      const second = await fetch(`${base}/verify/second.ai4`);
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toMatch(/^[1-9][0-9]*$/);
      expect(await second.json()).toEqual({ error: "too_many_requests" });
      const healthStarted = Date.now();
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      expect(Date.now() - healthStarted).toBeLessThan(500);
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(200);
      expect(server.activeVerifications()).toBe(1);
    } finally {
      release();
      await first;
      await close(server);
    }
  });

  it("maps a hard verification budget to unavailable and aborts the reader", async () => {
    let aborted = false;
    const logs: VerifyLogEvent[] = [];
    const server = createVerificationServer(
      {
        unsReader: (_name, context) =>
          new Promise((_resolve, reject) => {
            const signal = context?.signal;
            if (!signal) {
              reject(new Error("missing signal"));
              return;
            }
            signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                reject(new Error("aborted"));
              },
              { once: true },
            );
          }),
      },
      { maxVerifyMs: 200, logger: (event) => logs.push(event) },
    );
    const base = await listen(server);
    try {
      const started = Date.now();
      const response = await fetch(`${base}/verify/slowbox.ai4`);
      const elapsed = Date.now() - started;
      const body = (await response.json()) as {
        ok: boolean;
        proof_manifest: { status: string };
        domain_binding: { status: string };
        identity_binding: string;
      };
      expect(response.status).toBe(422);
      expect(elapsed).toBeLessThan(1_500);
      expect(body.ok).toBe(false);
      expect(body.proof_manifest.status).toBe("unavailable");
      expect(body.domain_binding.status).toBe("unavailable");
      expect(body.identity_binding).toBe("unavailable");
      expect(PROOF_STATUSES).toContain(body.proof_manifest.status);
      const text = JSON.stringify(body);
      expect(text).not.toContain("stack");
      expect(text).not.toContain("aborted");
      expect(text).not.toContain("AbortError");
      expect(text).not.toContain("time budget");
      expect(aborted).toBe(true);
      expect(logs[0]).toMatchObject({
        name: "slowbox.ai4",
        http_status: 422,
        proof_status: "unavailable",
        transport_failure: "timeout",
      });
      const settleDeadline = Date.now() + 1_000;
      while (server.activeVerifications() > 0 && Date.now() < settleDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(server.activeVerifications()).toBe(0);
    } finally {
      await close(server);
    }
  });

  it("stops new verification on shutdown and lets an in-flight request finish", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const server: VerificationServer = createVerificationServer(
      {
        unsReader: async (name) => {
          started();
          await gate;
          return found(name);
        },
      },
      { logger() {} },
    );
    const base = await listen(server);
    let exitCode: number | null = null;
    const trigger = installGracefulShutdown(server, {
      graceMs: 3_000,
      version: `${PACKAGE_VERSION}+unknown`,
      exit: (code) => {
        exitCode = code;
      },
      target: signalTarget(),
    });
    const first = fetch(`${base}/verify/inflight.ai4`);
    try {
      await startedPromise;
      trigger();
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(503);
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      const rejected = await fetch(`${base}/verify/later.ai4`);
      expect(rejected.status).toBe(503);
      expect(await rejected.json()).toEqual({ error: "draining" });
      release();
      const finished = await first;
      expect(finished.status).toBe(422);
      const body = (await finished.json()) as { proof_manifest?: { status?: string } };
      expect(body.proof_manifest?.status).toBe("unavailable");
      const deadline = Date.now() + 2_000;
      while (exitCode === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(exitCode).toBe(0);
    } finally {
      release();
    }
  });

  it("ends the process path when grace expires with verification still in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const server = createVerificationServer(
      {
        unsReader: async (name) => {
          started();
          await gate;
          return found(name);
        },
      },
      { logger() {} },
    );
    const base = await listen(server);
    let exitCode: number | null = null;
    const trigger = installGracefulShutdown(server, {
      graceMs: 50,
      exit: (code) => {
        exitCode = code;
      },
      target: signalTarget(),
    });
    const hung = fetch(`${base}/verify/hung.ai4`).catch(() => null);
    try {
      await startedPromise;
      const startedAt = Date.now();
      trigger();
      const deadline = Date.now() + 1_500;
      while (exitCode === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(exitCode).toBe(0);
      expect(Date.now() - startedAt).toBeLessThan(1_500);
    } finally {
      release();
      await hung;
    }
  });

  it("logs a shutdown error and exits nonzero when close fails", async () => {
    const server = createVerificationServer({}, { logger() {} });
    await listen(server);
    const stderr: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let exitCode: number | null = null;
    server.close = ((callback?: (error?: Error) => void) => {
      callback?.(Object.assign(new Error("close failed"), { code: "EFAIL" }));
      return server;
    }) as typeof server.close;
    const trigger = installGracefulShutdown(server, {
      graceMs: 1_000,
      version: `${PACKAGE_VERSION}+unknown`,
      exit: (code) => {
        exitCode = code;
      },
      target: signalTarget(),
    });
    try {
      trigger();
      const deadline = Date.now() + 1_000;
      while (exitCode === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(exitCode).toBe(1);
      const text = stderr.join("");
      expect(text).toContain("\"event\":\"shutdown_error\"");
      expect(text).toContain("close failed");
      expect(text).not.toContain("stack");
      expect(text).not.toContain("POLYGON_RPC_URL");
      expect(text).not.toContain("UD_API_KEY");
    } finally {
      process.stderr.write = original;
    }
  });

  it("exits nonzero immediately on a second signal and does not exit 0 later", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const server = createVerificationServer(
      {
        unsReader: async (name) => {
          started();
          await gate;
          return found(name);
        },
      },
      { logger() {} },
    );
    await listen(server);
    const codes: number[] = [];
    const trigger = installGracefulShutdown(server, {
      graceMs: 2_000,
      exit: (code) => {
        codes.push(code);
      },
      target: signalTarget(),
    });
    const hung = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/verify/second-signal.ai4`).catch(
      () => null,
    );
    try {
      await startedPromise;
      trigger();
      trigger();
      expect(codes).toEqual([1]);
      release();
      await hung;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(codes).toEqual([1]);
    } finally {
      release();
    }
  });
});

describe("proof transport classification", () => {
  it("uses only high-level categories and the closed proof vocabulary", () => {
    const base = {
      ok: false,
      name: "example.ai4",
      domain_binding: {
        status: "unavailable" as const,
        rule: "ai4-proof-domain-v0.1" as const,
        namehash: null,
        owner: null,
        record_keys: ["ai4.proof", "ai4.proof.sha256"] as ["ai4.proof", "ai4.proof.sha256"],
      },
      identity_binding: "unavailable" as const,
      overall: "name_only" as const,
      notes: [],
    };
    expect(
      classifyProofTransport({
        ...base,
        proof_manifest: {
          status: "unavailable",
          uri: "https://example.com/manifest.json",
          final_url: null,
          declared_sha256: "a".repeat(64),
          computed_sha256: null,
          schema_version: null,
          subject_name: null,
        },
      }),
    ).toBe("transport");
    expect(
      classifyProofTransport({
        ...base,
        proof_manifest: {
          status: "unavailable",
          uri: "https://example.com/manifest.json",
          final_url: "https://example.com/manifest.json",
          declared_sha256: "a".repeat(64),
          computed_sha256: null,
          schema_version: null,
          subject_name: null,
        },
      }),
    ).toBe("http");
    expect(
      classifyProofTransport({
        ...base,
        proof_manifest: {
          status: "verified",
          uri: "https://example.com/manifest.json",
          final_url: "https://example.com/manifest.json",
          declared_sha256: "a".repeat(64),
          computed_sha256: "a".repeat(64),
          schema_version: "ai4.proof-manifest.v1",
          subject_name: "example.ai4",
        },
      }),
    ).toBeNull();
    expect(PROOF_STATUSES).toEqual(["unavailable", "declared", "verified", "conflict", "unsupported"]);
  });
});

describe("parent abort on the pinned client", () => {
  it("stops before name resolution when the parent signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      safeFetchJsonBytes("https://example.invalid/manifest.json", undefined, { signal: controller.signal }),
    ).rejects.toThrow("manifest_timeout");
  });
});
