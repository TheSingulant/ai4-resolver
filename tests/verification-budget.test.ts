import dgram from "node:dgram";
import http, { type Server } from "node:http";
import type { lookup } from "node:dns/promises";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createVerificationServer } from "../src/api.js";
import { lookupManifestHost } from "../src/manifest-dns.js";
import { safeFetchJsonBytes } from "../src/safe-fetch.js";
import type { UnsResolution } from "../src/types.js";
import { unsNamehash } from "../src/uns.js";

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

function found(name: string): UnsResolution {
  const hashed = unsNamehash(name);
  return {
    name,
    tokenId: hashed.decimal,
    namehash: hashed.hex,
    owner: OWNER,
    resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    records: {
      "ai4.proof": "https://slow-dns.example/manifest.json",
      "ai4.proof.sha256": "ab".repeat(32),
    },
    source: "fixture",
    rpcSource: null,
    found: true,
    notes: [],
  };
}

function hangRpc(): http.Server & { stats: { opened: number; closed: number; maxOpen: number } } {
  let open = 0;
  const stats = { opened: 0, closed: 0, maxOpen: 0 };
  const server = http.createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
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
    });
  });
  return server;
}

describe("verification slot tracks real work", () => {
  it("keeps the slot while a manifest DNS lookup is still in flight", async () => {
    let releaseDns: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseDns = resolve;
    });
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let lowest = 0;
    const server = createVerificationServer(
      {
        unsReader: async (name) => found(name),
        dnsLookup: (async () => {
          markStarted();
          await gate;
          throw new Error("manifest_timeout");
        }) as typeof lookup,
      },
      {
        maxConcurrentVerify: 1,
        maxVerifyMs: 200,
        logger: () => {
          lowest = Math.min(lowest, server.activeVerifications());
        },
      },
    );
    const base = await listen(server);
    const first = fetch(`${base}/verify/slow-dns.ai4`);
    try {
      await started;
      expect(server.activeVerifications()).toBe(1);
      const early = await fetch(`${base}/verify/blocked.ai4`);
      expect(early.status).toBe(429);
      const response = await first;
      const body = (await response.json()) as { proof_manifest: { status: string } };
      expect(response.status).toBe(422);
      expect(body.proof_manifest.status).toBe("unavailable");
      expect(server.activeVerifications()).toBe(1);
      const during = await fetch(`${base}/verify/still-blocked.ai4`);
      expect(during.status).toBe(429);
      expect(server.activeVerifications()).toBe(1);
      releaseDns();
      await waitFor(() => server.activeVerifications() === 0);
      expect(server.activeVerifications()).toBe(0);
      expect(lowest).toBeGreaterThanOrEqual(0);
      const next = await fetch(`${base}/verify/after.ai4`);
      expect(next.status).not.toBe(429);
      await waitFor(() => server.activeVerifications() === 0);
      await new Promise((resolve) => setImmediate(resolve));
      expect(server.activeVerifications()).toBe(0);
    } finally {
      releaseDns();
      await close(server);
    }
  });

  it("keeps the slot while a hung RPC call is still settling", async () => {
    const rpc = hangRpc();
    const rpcBase = await listen(rpc);
    let lowest = 0;
    const server = createVerificationServer(
      { rpcUrl: rpcBase },
      {
        maxConcurrentVerify: 1,
        maxVerifyMs: 250,
        logger: () => {
          lowest = Math.min(lowest, server.activeVerifications());
        },
      },
    );
    const base = await listen(server);
    let activeAtHeaders = -1;
    const first = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.get(`${base}/verify/hung-rpc.ai4`, (res) => {
        activeAtHeaders = server.activeVerifications();
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
      });
      req.on("error", reject);
    });
    try {
      await waitFor(() => rpc.stats.opened >= 1);
      const early = await fetch(`${base}/verify/early-rpc.ai4`);
      expect(early.status).toBe(429);
      const response = await first;
      const body = JSON.parse(response.body) as { proof_manifest: { status: string } };
      expect(response.status).toBe(422);
      expect(body.proof_manifest.status).toBe("unavailable");
      expect(activeAtHeaders).toBe(1);
      expect(server.activeVerifications()).toBe(1);
      await waitFor(() => server.activeVerifications() === 0 && rpc.stats.closed === rpc.stats.opened);
      expect(rpc.stats.maxOpen).toBe(1);
      expect(lowest).toBeGreaterThanOrEqual(0);
      const next = await fetch(`${base}/verify/after-rpc.ai4`);
      expect(next.status).not.toBe(429);
      await waitFor(() => server.activeVerifications() === 0);
      await new Promise((resolve) => setImmediate(resolve));
      expect(server.activeVerifications()).toBe(0);
    } finally {
      await close(server);
      await close(rpc);
    }
  });

  it("cancels an in-flight manifest resolver when the parent signal aborts", async () => {
    const crashes: unknown[] = [];
    const onRejection = (error: unknown) => {
      crashes.push(error);
    };
    process.on("unhandledRejection", onRejection);
    const socket = dgram.createSocket("udp4");
    socket.on("error", () => {});
    socket.on("message", () => {});
    await new Promise<void>((resolve) => {
      socket.bind(0, "127.0.0.1", () => resolve());
    });
    const port = socket.address().port;
    const controller = new AbortController();
    const started = Date.now();
    const pending = lookupManifestHost("example.invalid", controller.signal, [`127.0.0.1:${port}`]);
    const abortTimer = setTimeout(() => controller.abort(), 40);
    try {
      await expect(pending).rejects.toThrow("manifest_timeout");
      expect(Date.now() - started).toBeLessThan(1_000);
      await new Promise((resolve) => setImmediate(resolve));
      expect(crashes).toEqual([]);
    } finally {
      clearTimeout(abortTimer);
      process.removeListener("unhandledRejection", onRejection);
      socket.close();
    }
  });

  it("preserves manifest_timeout from address selection", async () => {
    await expect(
      safeFetchJsonBytes("https://example.test/manifest.json", undefined, {
        dnsLookup: (async () => {
          throw new Error("manifest_timeout");
        }) as typeof lookup,
      }),
    ).rejects.toThrow("manifest_timeout");
  });
});
