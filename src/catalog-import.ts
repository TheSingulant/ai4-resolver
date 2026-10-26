import { readFileSync, writeFileSync } from "node:fs";
import { catalogMetrics, validateCatalog, type CatalogName } from "./names-catalog.js";

/** RFC 4180-compatible parser for the reviewed CSV; handles quoted commas and newlines. */
export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') {
      if (field !== "") throw new Error("unexpected quote");
      quoted = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      if (row.some(value => value !== "")) rows.push(row);
      row = []; field = "";
    } else field += c;
  }
  if (quoted) throw new Error("unterminated CSV quote");
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function loadCatalogCsv(input: string): CatalogName[] {
  const [header, ...rows] = parseCsv(input);
  if (!header) throw new Error("missing header");
  const required = ["name", "network", "token_id", "mint_time_utc", "mint_tx_hash", "mint_to", "current_owner"];
  const columns = required.map(key => {
    const index = header.indexOf(key);
    if (index < 0 || header.indexOf(key, index + 1) >= 0) throw new Error(`missing or duplicate column ${key}`);
    return index;
  });
  const records = rows.map((values, index) => {
    if (values.length !== header.length) throw new Error(`CSV width mismatch row ${index + 2}`);
    const [name, network, token_id, mint_time_utc, mint_tx_hash, mint_to, current_owner] =
      columns.map(i => values[i]!);
    if (network !== "polygon") throw new Error(`unexpected network at row ${index + 2}`);
    return { name: name!, chain: "137", token_id: token_id!, mint_time_utc: mint_time_utc!,
      mint_tx_hash: mint_tx_hash!, mint_to: mint_to!, current_owner: current_owner! };
  });
  validateCatalog(records);
  return records;
}

/**
 * Offline review artifact only. No public server, third-party publishing or live calls.
 * Usage: node dist/src/catalog-import.js <inventory.csv> <local-output.json>
 */
if (process.argv[1]?.endsWith("/catalog-import.js")) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error("usage: catalog-import <inventory.csv> <output.json>");
  const records = loadCatalogCsv(readFileSync(input, "utf8"));
  const snapshot = {
    schema: "ai4.names-catalog.v0.2",
    provenance: "reviewed local CSV; no live chain verification",
    ownershipIsHistoricalSnapshot: true,
    publicRedistributionApproved: false,
    metrics: catalogMetrics(records),
    records,
  };
  writeFileSync(output, JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
