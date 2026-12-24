/* AI4 Names Explorer: read-only browser interface. Never executes agent-provided services. */
const byId = id => document.getElementById(id);
const form = byId("search");
const nameInput = byId("name");
const button = byId("lookup");
const results = byId("results");
const status = byId("status");
const API_BASE = document.documentElement.dataset.apiBase || "/profile/";
function validName(raw) {
  const name = raw.trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai4$/.test(name) ? name : null;
}
function field(parent, key, value) {
  const row = document.createElement("div"); row.className = "field";
  const label = document.createElement("span"); label.className = "key"; label.textContent = key;
  const text = document.createElement("span"); text.className = "value";
  text.textContent = value === null || value === undefined || value === "" ? "Unavailable" : String(value);
  row.append(label, text); parent.append(row);
}
function fill(id, entries) { const p = byId(id); p.replaceChildren(); for (const [k,v] of entries) field(p,k,v); }
function bindingText(s) { return s === "verified" ? "Verified: owner-matched identity binding, not trust" : (s || "Unavailable"); }
function proofText(s) { return s === "verified" ? "Verified: proof bytes and subject binding, not truth or authority" : (s || "Unavailable"); }
function show(data) {
  const p = data?.profile;
  if (!p || p.schema_version !== "ai4.agent-profile.v0" || p.simulation || p.resolution?.source === "fixture") throw Error("No accepted live profile");
  const r = p.resolution, i = p.identity, b = p.binding, t = p.trust, a = p.authority;
  fill("ownership", [["Name",p.name],["Owner status",data.ok ? "Owner resolved" : "Owner unavailable"],["UNS owner",r.owner],["Resolver",r.resolver],["Network",r.chain_name+" ("+r.chain+")"],["Namehash",r.namehash],["Record source",r.source],["Checked",data.checked_at || "Unknown"],["Source limitation",r.source === "profile_api" ? "Public Profile API may omit unpublished records" : r.source === "proxy_reader" ? "Only known record keys are probed, not every possible on-chain key" : "Returned record set may not be complete"]]);
  fill("identity", [["Standard",i.standard],["Identity pointer",i.caip19],["Agent registry",i.agent_registry],["Agent ID",i.agent_id],["NFT owner",i.nft_owner],["Identity binding",bindingText(b.status)],["Rule",b.rule],["Record completeness",p.status.overall]]);
  fill("proof", [["Proof manifest",proofText(t.proof_manifest.status)],["Declared SHA-256",t.proof_manifest.declared_sha256],["Computed SHA-256",t.proof_manifest.computed_sha256],["Manifest subject",t.proof_manifest.subject_name],["Authority policy",a.policy],["Authority status",a.status]]);
  fill("services", [["MCP",p.services.mcp.endpoint],["MCP status",p.services.mcp.status],["A2A",p.services.a2a.endpoint],["A2A status",p.services.a2a.status],["Web",p.services.web.endpoint],["Web status",p.services.web.status]]);
  fill("wallets", [["ERC-8004 agent wallet",i.agent_wallet.address],["Payment addresses",p.wallets.payment.length === 0 ? "No payment addresses in returned records" : p.wallets.payment.map(w => w.record_key+": "+w.address).join(" | ")]]);
  byId("raw").textContent = JSON.stringify(p,null,2);
  results.hidden = false; status.textContent = data.ok ? "Read complete. Identity binding and proof are separate checks." : "The resolver could not establish a registered owner. This is not proof the name is available.";
}
let active = null;
form.addEventListener("submit", async e => {
  e.preventDefault();
  if (active) active.abort();
  results.hidden = true;
  const name = validName(nameInput.value);
  if (!name) { status.textContent = "Enter a valid second-level .ai4 name."; return; }
  active = new AbortController(); const current = active;
  button.disabled = true; status.textContent = "Reading .ai4 records...";
  try {
    const url = new URL(API_BASE+encodeURIComponent(name),document.baseURI);
    if (url.origin !== location.origin) throw Error("Explorer API must be same-origin");
    const response = await fetch(url,{signal:current.signal,headers:{Accept:"application/json"},credentials:"omit",cache:"no-store"});
    if (!response.ok) {
      if(response.status===404) throw Error("Name not found in the resolver read. This is not proof the name is available for registration.");
      if(response.status===429) throw Error("The resolver is busy. Retry shortly.");
      if(response.status===503) throw Error("Resolver unavailable. Nothing was verified.");
      throw Error("Lookup failed. No ownership or proof conclusion can be drawn.");
    }
    const data = await response.json();
    show(data);
    const share = new URL(location.href); share.searchParams.set("name",name);
    history.replaceState(null,"",share);
  } catch(error) {
    if (error?.name !== "AbortError") status.textContent = error instanceof Error ? error.message : "Lookup failed.";
  } finally { if (active === current) {active=null;button.disabled=false;} }
});
const requested = new URL(location.href).searchParams.get("name");
if (requested && validName(requested)) nameInput.value = validName(requested);
