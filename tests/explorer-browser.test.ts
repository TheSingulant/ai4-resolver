import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(new URL("../explorer/explorer.js", import.meta.url), "utf8");
const markup = readFileSync(new URL("../explorer/index.html", import.meta.url), "utf8");
const baseline = JSON.parse(readFileSync(new URL("../examples/architect.ai4.current.json", import.meta.url), "utf8"));
// The historical example predates the proof-manifest extension. Model the current
// AgentProfile schema explicitly for UI tests; this is not a fresh chain read.
baseline.trust.proof_manifest = {
  status: "unavailable", uri: null, final_url: null,
  declared_sha256: null, computed_sha256: null,
  schema_version: null, subject_name: null,
  domain_binding: {
    rule: "ai4-proof-domain-v0.1", name: "architect.ai4",
    namehash: baseline.resolution.namehash, owner: baseline.resolution.owner,
    record_keys: ["ai4.proof", "ai4.proof.sha256"],
  },
  notes: [],
};

class ElementStub {
  textContent = "";
  hidden = false;
  disabled = false;
  value = "";
  children: ElementStub[] = [];
  listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
  append(...children: ElementStub[]): void { this.children.push(...children); }
  replaceChildren(...children: ElementStub[]): void { this.children = [...children]; }
  addEventListener(name: string, fn: (event: { preventDefault(): void }) => Promise<void>): void {
    this.listeners.set(name, fn);
  }
}
function makeBrowser(fetchImpl: typeof fetch, apiBase = ""): {
  ctx: Context;
  el: (name: string) => ElementStub;
  submit: () => Promise<void>;
  sharePaths: string[];
} {
  const elements = new Map<string, ElementStub>();
  const el = (name: string) => {
    if (!elements.has(name)) elements.set(name, new ElementStub());
    return elements.get(name)!;
  };
  el("name").value = "architect.ai4";
  const sharePaths: string[] = [];
  const origin = "https://www.thesingulant.ai";
  const href = origin + "/names/";
  const ctx = createContext({
    document: {
      getElementById: el,
      createElement: (_tag: string) => new ElementStub(),
      documentElement: { dataset: { apiBase } },
      baseURI: href,
    },
    location: { origin, href },
    history: { replaceState(_state: unknown, _unused: string, url: URL) { sharePaths.push(url.toString()); } },
    URL,
    AbortController,
    fetch: fetchImpl,
    encodeURIComponent,
  });
  runInContext(script, ctx);
  const submit = async () => {
    const handler = el("search").listeners.get("submit");
    if (!handler) throw Error("search handler missing");
    await handler({ preventDefault() {} });
  };
  return { ctx, el, submit, sharePaths };
}
function valuesOf(el: ElementStub): string[] {
  return el.children.flatMap(child => [child.textContent, ...valuesOf(child)]);
}
function liveResponse(profile = baseline): Response {
  return { ok: true, status: 200, json: async () => ({ ok: true, checked_at: "2026-10-25T20:00:00Z", profile }) } as Response;
}

describe("Names Explorer browser behavior (isolated DOM model)", () => {
  it("uses only local JavaScript and contains no checkout or wallet-signing UI", () => {
    expect(markup).toContain('src="./explorer.js"');
    expect(markup).toContain('href="./explorer.css"');
    expect(markup).not.toContain("<style>");
    expect(markup).not.toMatch(/\sstyle=["']/);
    expect(markup).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(markup).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(markup).not.toContain("window.ethereum");
    expect(markup).not.toContain("<iframe");
    expect(script).not.toContain(".innerHTML");
  });
  it("renders untrusted agent metadata as text, not HTML", async () => {
    const payload = '<img src=x onerror="alert(1)">';
    const profile = structuredClone(baseline);
    profile.services.mcp.endpoint = payload;
    profile.services.mcp.status = "declared";
    profile.authority.policy = payload;
    const fetchMock = vi.fn(async () => liveResponse(profile));
    const browser = makeBrowser(fetchMock as unknown as typeof fetch);
    await browser.submit();
    expect(browser.el("results").hidden).toBe(false);
    expect(valuesOf(browser.el("services"))).toContain(payload);
    expect(valuesOf(browser.el("proof"))).toContain(payload);
    expect(browser.el("raw").textContent).toContain("<img src=x onerror=");
    expect(browser.el("raw").textContent).toContain("alert(1)");
    expect(browser.sharePaths).toEqual(["https://www.thesingulant.ai/names/?name=architect.ai4"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("rejects non-.ai4 input before a network request", async () => {
    const fetchMock = vi.fn(async () => liveResponse());
    const browser = makeBrowser(fetchMock as unknown as typeof fetch);
    browser.el("name").value = "not-an-ai4-domain.com";
    await browser.submit();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(browser.el("status").textContent).toContain("valid second-level .ai4");
  });
  it("treats 404 as unknown registration state, not availability", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404 }));
    const browser = makeBrowser(fetchMock as unknown as typeof fetch);
    await browser.submit();
    expect(browser.el("results").hidden).toBe(true);
    expect(browser.el("status").textContent).toContain("not proof the name is available");
    expect(browser.sharePaths).toEqual([]);
  });
  it("refuses a cross-origin API base before any outbound call", async () => {
    const fetchMock = vi.fn(async () => liveResponse());
    const browser = makeBrowser(fetchMock as unknown as typeof fetch, "https://attacker.example/profile/");
    await browser.submit();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(browser.el("status").textContent).toContain("same-origin");
  });
  it("refuses simulated data even when the API incorrectly reports 200", async () => {
    const profile = structuredClone(baseline);
    profile.simulation = { label: "SIMULATED / NOT ON-CHAIN" };
    const browser = makeBrowser((async () => liveResponse(profile)) as unknown as typeof fetch);
    await browser.submit();
    expect(browser.el("results").hidden).toBe(true);
    expect(browser.el("status").textContent).toContain("No accepted live profile");
  });
});
