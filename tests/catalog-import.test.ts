import { describe, expect, it } from "vitest";
import { loadCatalogCsv, parseCsv } from "../src/catalog-import.js";

const owner = "0x" + "1".repeat(40);
const tx = "0x" + "a".repeat(64);
const header = "name,network,token_id,mint_time_utc,mint_tx_hash,mint_to,current_owner";
const valid = `alpha.ai4,polygon,1,2025-10-23T14:39:37Z,${tx},${owner},${owner}`;

describe("catalog CSV ingestion", () => {
  it("parses quoted commas and line breaks", () => {
    expect(parseCsv('a,b\n"x,y","two\nlines"\n')).toEqual([["a", "b"], ["x,y", "two\nlines"]]);
  });
  it("loads valid inventory records", () => {
    expect(loadCatalogCsv(header + "\n" + valid + "\n")).toMatchObject([{ name: "alpha.ai4", chain: "137" }]);
  });
  it("rejects missing columns", () => {
    expect(() => loadCatalogCsv("name,network\nalpha.ai4,polygon")).toThrow(/column/);
  });
  it("rejects invalid networks", () => {
    expect(() => loadCatalogCsv(header + "\n" + valid.replace("polygon", "ethereum"))).toThrow(/network/);
  });
  it("rejects duplicate token identifiers", () => {
    expect(() => loadCatalogCsv(header + "\n" + valid + "\n" + valid.replace("alpha.ai4", "beta.ai4"))).toThrow(/duplicate/);
  });
});
