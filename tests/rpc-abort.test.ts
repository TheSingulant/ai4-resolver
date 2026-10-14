import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createVerificationServer } from "../src/api.js";
import { openJsonRpcProvider } from "../src/rpc-transport.js";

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

function waitFor(ready: () => boolean, ms = 2_000): Promise<void> {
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

function hangRpc(): http.Server & { stats: { opened: number; closed: number; maxOpen: number } } {
  let open = 0;
  const stats = { opened: 0, closed: 0, maxOpen: 0 };
  const server = http.createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    server.emit("rpc-request");
  }) as http.Server & { stats: { opened: number; closed: number; maxOpen: number } };
  server.stats = stats;
  server.requestTimeout = 0;
  server.on("clientError", () => {});
  server.on("connection", (socket: Socket) => {
    socket.on("error", () => {});
    stats.opened += 1;
    open += 1;
    stats.maxOpen = Math.max(stats.maxOpen, open);
    socket.on("close", () => {
      open -= 1;
      stats.closed += 1;
      if (open === 0) server.emit("rpc-idle");
    });
  });
  return server;
}

describe("abortable JSON-RPC transport", () => {
  it("returns a normal JSON-RPC result", async () => {
    const rpc = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number | string };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x10" }));
      });
    });
    const base = await listen(rpc);
    const { provider, stop } = openJsonRpcProvider(base, 137);
    try {
      await expect(provider.send("eth_blockNumber", [])).resolves.toBe("0x10");
    } finally {
      stop();
      await close(rpc);
    }
  });

  it("aborts a hung ProxyReader call on budget without crashing", async () => {
    // Deterministic version. The old test raced a 250 ms wall-clock budget against
    // the first RPC socket open. Under CPU load the budget fired before any socket
    // opened, so the verification ended early and waitFor(opened >= 1) timed out.
    // Here the abort is triggered only after the hung RPC has received the request,
    // through the same parent signal that runWithBudget combines with its timer.
    const crashes: unknown[] = [];
    const onUncaught = (error: unknown) => {
      crashes.push(error);
    };
    const onRejection = (error: unknown) => {
      crashes.push(error);
    };
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onRejection);
    const rpc = hangRpc();
    const rpcBase = await listen(rpc);
    const budget = new AbortController();
    let activeAtTimeout = -1;
    const server = createVerificationServer(
      { rpcUrl: rpcBase, signal: budget.signal },
      {
        maxVerifyMs: 60_000,
        maxConcurrentVerify: 1,
        logger: (event) => {
          if (event.transport_failure === "timeout") activeAtTimeout = server.activeVerifications();
        },
      },
    );
    const base = await listen(server);
    const requested = new Promise<void>((resolve) => rpc.once("rpc-request", () => resolve()));
    const first = fetch(`${base}/verify/example.ai4`);
    try {
      await requested;
      expect(server.activeVerifications()).toBe(1);
      expect(rpc.stats.opened).toBe(1);
      const second = await fetch(`${base}/verify/other.ai4`);
      expect(second.status).toBe(429);
      expect(server.activeVerifications()).toBe(1);
      const idle = new Promise<void>((resolve) => rpc.once("rpc-idle", () => resolve()));
      budget.abort();
      const response = await first;
      const text = await response.text();
      const body = JSON.parse(text) as {
        ok: boolean;
        proof_manifest: { status: string };
        domain_binding: { status: string };
        identity_binding: string;
      };
      expect(response.status).toBe(422);
      expect(body.ok).toBe(false);
      expect(body.proof_manifest.status).toBe("unavailable");
      expect(body.domain_binding.status).toBe("unavailable");
      expect(body.identity_binding).toBe("unavailable");
      expect(text).not.toContain("request cancelled");
      expect(text).not.toContain("UNSUPPORTED_OPERATION");
      expect(activeAtTimeout).toBe(1);
      await idle;
      await waitFor(() => server.activeVerifications() === 0);
      expect(rpc.stats.opened).toBe(1);
      expect(rpc.stats.maxOpen).toBe(1);
      expect(rpc.stats.closed).toBe(rpc.stats.opened);
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      const third = await fetch(`${base}/verify/later.ai4`);
      expect(third.status).not.toBe(429);
      await third.text();
      await waitFor(() => server.activeVerifications() === 0);
      await new Promise((resolve) => setImmediate(resolve));
      expect(crashes).toEqual([]);
    } finally {
      process.removeListener("uncaughtException", onUncaught);
      process.removeListener("unhandledRejection", onRejection);
      await close(server);
      await close(rpc);
    }
  });
});
