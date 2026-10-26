import { describe, expect, it } from "vitest";
import { catalogMetrics, searchCatalog, validateCatalog, type CatalogName } from "../src/names-catalog.js";

const a: CatalogName = {
  name: "alpha.ai4", chain: "137", token_id: "1",
  mint_time_utc: "2025-10-23T14:39:37Z",
  mint_tx_hash: "0x" + "a".repeat(64),
  mint_to: "0x" + "1".repeat(40),
  current_owner: "0x" + "1".repeat(40),
};
const b: CatalogName = {
  ...a, name: "beta.ai4", token_id: "2", mint_time_utc: "2025-11-01T00:00:00Z",
  current_owner: "0x" + "2".repeat(40),
};

describe("names catalog", () => {
  it("calculates historical mint and ownership metrics without inventing agents", () => {
    expect(catalogMetrics([a, b])).toEqual({
      total: 2, uniqueCurrentHolders: 2, originalOwnerCount: 1,
      originalOwnerPercent: 50, agentCount: null,
      monthlyMints: [
        { month: "2025-10", mints: 1, cumulative: 1 },
        { month: "2025-11", mints: 1, cumulative: 2 },
      ],
    });
  });
  it("rejects duplicate token identifiers on a chain", () => {
    expect(() => validateCatalog([a, { ...a, name: "another.ai4" }])).toThrow(/duplicate/);
  });
  it("rejects malformed transaction evidence", () => {
    expect(() => validateCatalog([{ ...a, mint_tx_hash: "invalid" }])).toThrow(/transaction/);
  });
  it("bounds search results", () => {
    expect(searchCatalog([a, b], "ALPHA")).toEqual([a]);
    expect(() => searchCatalog([a], "", 101)).toThrow(/limit/);
  });
});
