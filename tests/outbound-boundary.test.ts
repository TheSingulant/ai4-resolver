import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readProofKeys } from "../verify/lookup.js";

/**
 * Architectural guard over the production build set (tsconfig.build.json includes).
 * Outbound JSON-RPC must go through src/rpc-transport.ts. Raw sockets and HTTP clients
 * are confined to the hardened transports. Global fetch is not used at all, including
 * through globalThis.fetch, globalThis["fetch"], or destructuring.
 */
const ROOT = path.resolve(__dirname, "..");
const RAW_RPC_ALLOWED = new Set(["src/rpc-transport.ts"]);
const RAW_SOCKET_ALLOWED = new Set(["src/rpc-transport.ts", "src/safe-fetch.ts", "src/manifest-dns.ts"]);
/** No production file may call global fetch. Unstoppable API reads use the pinned client. */
const GLOBAL_FETCH_ALLOWED = new Set<string>();
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);

function productionFiles(): string[] {
  const configPath = path.join(ROOT, "tsconfig.build.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  return parsed.fileNames.map((file) => path.relative(ROOT, file).split(path.sep).join("/")).sort();
}

interface Finding {
  file: string;
  line: number;
  kind: string;
}

function isGlobalObjectFetch(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text === "fetch" && ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text);
  }
  if (ts.isElementAccessExpression(node)) {
    return ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text)
      && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "fetch";
  }
  if (ts.isBindingElement(node)) {
    const key = node.propertyName ?? node.name;
    return (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === "fetch";
  }
  return false;
}

function isGlobalFetchValue(node: ts.Identifier): boolean {
  if (node.text !== "fetch") return false;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isTypeQueryNode(parent)) return false;
  if ((ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isPropertySignature(parent)) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
  return true;
}

function scan(file: string): Finding[] {
  const text = readFileSync(path.join(ROOT, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const add = (node: ts.Node, kind: string) =>
    findings.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, kind });
  const visit = (node: ts.Node) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if ((name === "JsonRpcProvider" || name === "FetchRequest") && !RAW_RPC_ALLOWED.has(file)) add(node, `new ${name}`);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const target = `${node.expression.text}.${node.name.text}`;
      if (["http.request", "https.request", "http.get", "https.get", "tls.connect", "net.connect", "net.createConnection"].includes(target)
        && !RAW_SOCKET_ALLOWED.has(file)) add(node, target);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (["undici", "node-fetch", "axios", "got"].includes(mod)) add(node, `import ${mod}`);
    }
    if (ts.isIdentifier(node) && isGlobalFetchValue(node) && !GLOBAL_FETCH_ALLOWED.has(file)) add(node, "global fetch");
    if (isGlobalObjectFetch(node) && !GLOBAL_FETCH_ALLOWED.has(file)) add(node, "global fetch alias");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

describe("production outbound network boundary", () => {
  it("covers the production build set", () => {
    const files = productionFiles();
    expect(files).toContain("server.ts");
    expect(files).toContain("src/erc8004.ts");
    expect(files).toContain("src/resolve.ts");
    expect(files.some((file) => file.startsWith("verify/") || file.startsWith("tests/"))).toBe(false);
  });

  it("keeps JSON-RPC on openJsonRpcProvider and remote documents on the pinned client", () => {
    const findings = productionFiles().flatMap(scan);
    expect(findings).toEqual([]);
  });

  it("detects a raw provider, a raw socket, and global fetch in a synthetic file", () => {
    const sample = ts.createSourceFile(
      "x.ts",
      'const p = new JsonRpcProvider("u"); https.request("u"); await fetch("u"); type F = typeof fetch;',
      ts.ScriptTarget.Latest,
      true,
    );
    const kinds: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) kinds.push(`new ${node.expression.text}`);
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) kinds.push(`${node.expression.text}.${node.name.text}`);
      if (ts.isIdentifier(node) && isGlobalFetchValue(node)) kinds.push("global fetch");
      ts.forEachChild(node, visit);
    };
    visit(sample);
    expect(kinds).toEqual(["new JsonRpcProvider", "https.request", "global fetch"]);
  });

  it("detects globalThis.fetch, element access, and destructured aliases", () => {
    const sample = ts.createSourceFile(
      "y.ts",
      'const a = globalThis.fetch; const b = globalThis["fetch"]; const { fetch: c } = globalThis; const { fetch } = self; const ok = client.fetch;',
      ts.ScriptTarget.Latest,
      true,
    );
    let hits = 0;
    const visit = (node: ts.Node) => {
      if (isGlobalObjectFetch(node)) hits += 1;
      ts.forEachChild(node, visit);
    };
    visit(sample);
    expect(hits).toBe(4);
  });
});

describe("preview lookup proof key read uses the hardened transport", () => {
  function rpc(status: number, headers: Record<string, string> = {}): http.Server & { hits: number } {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        server.hits += 1;
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x" }));
      });
    }) as http.Server & { hits: number };
    server.hits = 0;
    return server;
  }
  async function listen(server: http.Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  async function close(server: http.Server): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  it("fails closed on 429 with one request and no backoff", async () => {
    const server = rpc(429, { "retry-after": "120" });
    const base = await listen(server);
    const started = Date.now();
    try {
      await expect(readProofKeys("example.ai4", base)).rejects.toMatchObject({ code: "transport" });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(server.hits).toBe(1);
    } finally {
      await close(server);
    }
  });

  it("rejects 3xx and never contacts the Location target", async () => {
    const target = rpc(200);
    const targetBase = await listen(target);
    const server = rpc(302, { location: `${targetBase}/` });
    const base = await listen(server);
    try {
      await expect(readProofKeys("example.ai4", base)).rejects.toMatchObject({ code: "transport" });
      expect(server.hits).toBe(1);
      expect(target.hits).toBe(0);
    } finally {
      await close(server);
      await close(target);
    }
  });

  it("stops on abort", async () => {
    const hang = http.createServer(() => {});
    const base = await listen(hang);
    const controller = new AbortController();
    try {
      const pending = readProofKeys("example.ai4", base, controller.signal);
      await new Promise((resolve) => setTimeout(resolve, 50));
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: "transport" });
    } finally {
      await close(hang);
    }
  });
});
