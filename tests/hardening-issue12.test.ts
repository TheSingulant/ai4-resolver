import http from "node:http";
import net from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createVerificationServer, type VerifyLogEvent } from "../src/api.js";
import { openJsonRpcProvider, rejectedRpcStatus } from "../src/rpc-transport.js";
import { DEFAULT_ALLOWED_ORIGIN, isLoopbackOriginHost, loadVerifierConfig } from "../src/runtime-config.js";

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

function waitFor(ready: () => boolean, ms = 3_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (ready()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error("timed out"));
      }
    }, 10);
  });
}

/** RPC double that answers every request with one fixed status and counts requests. */
function statusRpc(status: number, headers: Record<string, string> = {}): http.Server & { hits: number } {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      server.hits += 1;
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }));
    });
  }) as http.Server & { hits: number };
  server.hits = 0;
  return server;
}

function corsOrigin(value: string): { ok: boolean; origin: string } {
  const loaded = loadVerifierConfig({ AI4_ALLOWED_ORIGIN: value });
  return { ok: !loaded.errors.includes("AI4_ALLOWED_ORIGIN"), origin: loaded.runtime.allowedOrigin };
}

describe("issue 12: JSON-RPC 429 and 3xx", () => {
  it("classifies only 3xx and 429 as rejected statuses", () => {
    for (const code of [300, 301, 302, 303, 304, 307, 308, 399]) expect(rejectedRpcStatus(code)).toBe("rpc_redirect_rejected");
    expect(rejectedRpcStatus(429)).toBe("rpc_rate_limited");
    for (const code of [200, 400, 404, 500, 503]) expect(rejectedRpcStatus(code)).toBeNull();
  });

  it("fails a 429 immediately with exactly one request and no ethers backoff", async () => {
    const rpc = statusRpc(429, { "retry-after": "120" });
    const base = await listen(rpc);
    const { provider, stop } = openJsonRpcProvider(base, 137);
    const started = Date.now();
    try {
      await expect(provider.send("eth_blockNumber", [])).rejects.toBeTruthy();
      expect(Date.now() - started).toBeLessThan(1_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(rpc.hits).toBe(1);
    } finally {
      stop();
      await close(rpc);
    }
  });

  it.each([301, 302, 307, 308])("rejects a %i redirect and never contacts the Location target", async (code) => {
    const target = statusRpc(200);
    const targetBase = await listen(target);
    const rpc = statusRpc(code, { location: `${targetBase}/` });
    const base = await listen(rpc);
    const { provider, stop } = openJsonRpcProvider(base, 137);
    try {
      await expect(provider.send("eth_blockNumber", [])).rejects.toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(rpc.hits).toBe(1);
      expect(target.hits).toBe(0);
    } finally {
      stop();
      await close(rpc);
      await close(target);
    }
  });
});

describe("issue 12: CORS origin policy", () => {
  it("accepts https and plain http only for loopback origins", () => {
    expect(corsOrigin("https://www.thesingulant.ai")).toEqual({ ok: true, origin: "https://www.thesingulant.ai" });
    expect(corsOrigin("http://localhost:5173")).toEqual({ ok: true, origin: "http://localhost:5173" });
    expect(corsOrigin("http://127.0.0.1:8080")).toEqual({ ok: true, origin: "http://127.0.0.1:8080" });
    expect(corsOrigin("http://127.5.6.7")).toEqual({ ok: true, origin: "http://127.5.6.7" });
    expect(corsOrigin("http://[::1]:3000")).toEqual({ ok: true, origin: "http://[::1]:3000" });
  });

  it.each([
    "http://www.thesingulant.ai",
    "http://example.com",
    "http://10.0.0.5",
    "http://192.168.1.10",
    "http://localhost.example.com",
    "http://127.0.0.1.nip.io",
    "http://[::2]",
  ])("rejects remote plain http origin %s and falls back to the default", (value) => {
    expect(corsOrigin(value)).toEqual({ ok: false, origin: DEFAULT_ALLOWED_ORIGIN });
  });

  it("matches only exact loopback hosts", () => {
    expect(isLoopbackOriginHost("LOCALHOST")).toBe(true);
    expect(isLoopbackOriginHost("127.0.0.1")).toBe(true);
    expect(isLoopbackOriginHost("[::1]")).toBe(true);
    expect(isLoopbackOriginHost("127.0.0.256")).toBe(false);
    expect(isLoopbackOriginHost("128.0.0.1")).toBe(false);
    expect(isLoopbackOriginHost("localhost.")).toBe(false);
  });

  it("serves CORS to the configured loopback http origin and not to unlisted https origins", async () => {
    const server = createVerificationServer({}, { allowedOrigin: "http://localhost:5173", logger() {} });
    const base = await listen(server);
    try {
      const allowed = await fetch(`${base}/healthz`, { headers: { origin: "http://localhost:5173" } });
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
      const unlisted = await fetch(`${base}/healthz`, { headers: { origin: "https://other.example" } });
      expect(unlisted.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await close(server);
    }
  });
});

describe("issue 12: OPTIONS and saturation", () => {
  it("allows only the Accept request header on preflight", async () => {
    const server = createVerificationServer({}, { logger() {} });
    const base = await listen(server);
    try {
      const preflight = await fetch(`${base}/verify/example.ai4`, {
        method: "OPTIONS",
        headers: {
          origin: DEFAULT_ALLOWED_ORIGIN,
          "access-control-request-method": "GET",
          "access-control-request-headers": "accept, content-type, authorization",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-headers")).toBe("Accept");
      expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, HEAD, OPTIONS");
      expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    } finally {
      await close(server);
    }
  });

  it("returns 429 without Retry-After when the process cap is full", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const server = createVerificationServer(
      {
        unsReader: async () => {
          entered = true;
          await gate;
          throw new Error("unused");
        },
      },
      { maxConcurrentVerify: 1, logger() {} },
    );
    const base = await listen(server);
    const first = fetch(`${base}/verify/first.ai4`);
    try {
      await waitFor(() => entered);
      const second = await fetch(`${base}/verify/second.ai4`);
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toBeNull();
      expect(await second.json()).toEqual({ error: "too_many_requests" });
    } finally {
      release();
      await first.catch(() => undefined);
      await close(server);
    }
  });
});

describe("issue 12: client disconnect", () => {
  it("aborts verification, closes the outbound RPC socket, and releases the slot", async () => {
    const crashes: unknown[] = [];
    const onCrash = (error: unknown) => crashes.push(error);
    process.on("uncaughtException", onCrash);
    process.on("unhandledRejection", onCrash);
    let open = 0;
    let opened = 0;
    const rpc = http.createServer((req) => {
      req.on("error", () => {});
    });
    rpc.requestTimeout = 0;
    rpc.on("connection", (socket: Socket) => {
      socket.on("error", () => {});
      opened += 1;
      open += 1;
      socket.on("close", () => {
        open -= 1;
      });
    });
    const rpcBase = await listen(rpc);
    const events: VerifyLogEvent[] = [];
    const server = createVerificationServer(
      { rpcUrl: rpcBase },
      { maxVerifyMs: 60_000, maxConcurrentVerify: 1, logger: (event) => events.push(event) },
    );
    const base = await listen(server);
    const client = new AbortController();
    const pending = fetch(`${base}/verify/example.ai4`, { signal: client.signal }).catch(() => "aborted");
    try {
      await waitFor(() => opened >= 1);
      expect(server.activeVerifications()).toBe(1);
      const abortedAt = Date.now();
      client.abort();
      expect(await pending).toBe("aborted");
      await waitFor(() => server.activeVerifications() === 0 && open === 0);
      expect(Date.now() - abortedAt).toBeLessThan(3_000);
      await waitFor(() => events.length > 0);
      expect(events.at(-1)?.http_status).toBe(499);
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      await new Promise((resolve) => setImmediate(resolve));
      expect(crashes).toEqual([]);
    } finally {
      process.removeListener("uncaughtException", onCrash);
      process.removeListener("unhandledRejection", onCrash);
      await close(server);
      await close(rpc);
    }
  });

  it("treats a client half-close as a disconnect because Node ends that socket", async () => {
    let seen: AbortSignal | undefined;
    let entered: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const server = createVerificationServer(
      {
        unsReader: (_name, context) => {
          seen = context?.signal;
          entered();
          return new Promise((_resolve, reject) => {
            context?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
      },
      { maxVerifyMs: 60_000, maxConcurrentVerify: 1, logger() {} },
    );
    const base = await listen(server);
    const port = Number(new URL(base).port);
    const received: Buffer[] = [];
    const socket = net.connect(port, "127.0.0.1");
    const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    socket.on("data", (chunk: Buffer) => received.push(chunk));
    socket.on("error", () => {});
    try {
      socket.write("GET /verify/example.ai4 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
      await started;
      socket.end();
      await closed;
      await waitFor(() => server.activeVerifications() === 0);
      expect(seen?.aborted).toBe(true);
      expect(Buffer.concat(received).length).toBe(0);
    } finally {
      socket.destroy();
      await close(server);
    }
  });

  it("does not abort a request whose response completed normally", async () => {
    let seen: AbortSignal | undefined;
    const server = createVerificationServer(
      {
        unsReader: async (_name, context) => {
          seen = context?.signal;
          throw new Error("not found");
        },
      },
      { logger() {} },
    );
    const base = await listen(server);
    try {
      const response = await fetch(`${base}/verify/example.ai4`);
      await response.text();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(seen).toBeDefined();
      expect(seen?.aborted).toBe(false);
    } finally {
      await close(server);
    }
  });
});
