import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createVerificationServer } from "../src/api.js";
import type { UnsResolution } from "../src/types.js";
import { unsNamehash } from "../src/uns.js";

function found(name: string): UnsResolution {
  const hash = unsNamehash(name);
  return {
    name, tokenId: hash.decimal, namehash: hash.hex,
    owner: "0xA3Ac252805dbC452c232dFb2b5eEF7F3f274501D",
    resolver: "0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f",
    records: {}, source: "proxy_reader", rpcSource: "test:injected",
    found: true, notes: [],
  };
}
async function start(server: Server): Promise<string> {
  await new Promise<void>((resolve,reject) => {
    server.once("error", reject);
    server.listen(0,"127.0.0.1",()=>resolve());
  });
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
describe("Names Explorer profile endpoint", () => {
  it("returns real-schema name_only without inventing trust or identity", async () => {
    const server = createVerificationServer({unsReader: async name => found(name)}, {logger() {}});
    const base=await start(server);
    try {
      const res=await fetch(base+"/profile/ARCHITECT.ai4");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body=await res.json();
      expect(body.ok).toBe(true);
      expect(body.profile.name).toBe("architect.ai4");
      expect(body.profile.schema_version).toBe("ai4.agent-profile.v0");
      expect(body.profile.resolution.source).toBe("proxy_reader");
      expect(body.profile.status.overall).toBe("name_only");
      expect(body.profile.binding.status).toBe("unavailable");
      expect(body.profile.trust.proof_manifest.status).toBe("unavailable");
      expect(body.profile.simulation).toBe(null);
      expect(body.checked_at).toMatch(/^20\d\d-/);
      const head=await fetch(base+"/profile/architect.ai4",{method:"HEAD"});
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
    } finally { await close(server); }
  });
  it("blocks simulated profiles, invalid names, and cross-origin browser access", async () => {
    const server = createVerificationServer({unsReader: async name => ({...found(name), source:"fixture"})}, {logger() {}});
    const base=await start(server);
    try {
      expect((await fetch(base+"/profile/not-a-name")).status).toBe(400);
      const res=await fetch(base+"/profile/architect.ai4",{headers:{Origin:"https://untrusted.example"}});
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBe(null);
      expect((await res.json()).error).toBe("simulation_not_live");
    } finally { await close(server); }
  });
  it("does not claim an unresolved name is available", async () => {
    const server = createVerificationServer({unsReader: async name => ({...found(name), owner: null, tokenId: null, found: false})}, {logger() {}});
    const base=await start(server);
    try {
      const res=await fetch(base+"/profile/unknown.ai4");
      expect(res.status).toBe(404);
      const body=await res.json();
      expect(body).toEqual({ error: "name_not_found" });
      expect(JSON.stringify(body)).not.toContain("available");
    } finally { await close(server); }
  });
  it("distinguishes a read failure from an unregistered name", async () => {
    const server = createVerificationServer({unsReader: async () => { throw new Error("rpc_unavailable"); }}, {logger() {}});
    const base=await start(server);
    try {
      const res=await fetch(base+"/profile/architect.ai4");
      expect(res.status).toBe(503);
      const body=await res.json();
      expect(body).toEqual({error:"lookup_unavailable"});
      expect(JSON.stringify(body)).not.toContain("rpc_unavailable");
    } finally { await close(server); }
  });
  it("never grants execution permission when a name only resolves", async () => {
    const server = createVerificationServer({unsReader: async name => found(name)}, {logger() {}});
    const base=await start(server);
    try {
      const res=await fetch(base+"/profile/architect.ai4");
      const body=await res.json();
      expect(body.profile.authority.status).toBe("unavailable");
      expect(body.profile.identity.agent_wallet.address).toBe(null);
      expect(body.profile.wallets.payment).toEqual([]);
    } finally { await close(server); }
  });
  it("preserves verifier response and rejects incorrect methods",async () => {
    const server=createVerificationServer({unsReader: async name => found(name)},{logger() {}});
    const base=await start(server);
    try {
      const verify=await fetch(base+"/verify/architect.ai4");
      expect(verify.status).toBe(422);
      const body=await verify.json();
      expect(body.proof_manifest.status).toBe("unavailable");
      expect(body.profile).toBeUndefined();
      expect((await fetch(base+"/profile/architect.ai4",{method:"POST"})).status).toBe(405);
    }finally{await close(server);}
  });
});
