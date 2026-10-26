/**
 * Names Explorer v0.2: pure, read-only catalog analytics.
 * This module does not fetch external URLs, resolve agents, or write to a chain.
 * Feed it reviewed inventory records only; redistribution rights remain gated.
 */
export interface CatalogName {
  name: string;
  chain: string;
  token_id: string;
  mint_time_utc: string;
  mint_tx_hash: string;
  mint_to: string;
  current_owner: string;
}

export interface CatalogMetrics {
  total: number;
  uniqueCurrentHolders: number;
  originalOwnerCount: number;
  originalOwnerPercent: number;
  monthlyMints: { month: string; mints: number; cumulative: number }[];
  agentCount: null;
}

const validName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai4$/;
const address = /^0x[a-fA-F0-9]{40}$/;
const transaction = /^0x[a-fA-F0-9]{64}$/;

export function validateCatalog(records: readonly CatalogName[]): void {
  const keys = new Set<string>();
  for (const [index, row] of records.entries()) {
    if (!validName.test(row.name)) throw new Error(`invalid name at row ${index}`);
    if (!/^\d+$/.test(row.token_id)) throw new Error(`invalid token at row ${index}`);
    if (!address.test(row.mint_to) || !address.test(row.current_owner)) throw new Error(`invalid owner at row ${index}`);
    if (!transaction.test(row.mint_tx_hash)) throw new Error(`invalid mint transaction at row ${index}`);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(row.mint_time_utc) || Number.isNaN(Date.parse(row.mint_time_utc))) {
      throw new Error(`invalid UTC mint timestamp at row ${index}`);
    }
    const key = `${row.chain}:${row.token_id}`;
    if (keys.has(key)) throw new Error(`duplicate chain/token at row ${index}`);
    keys.add(key);
  }
}

export function catalogMetrics(records: readonly CatalogName[]): CatalogMetrics {
  validateCatalog(records);
  const months = new Map<string, number>();
  const holders = new Set<string>();
  let originalOwnerCount = 0;
  for (const row of records) {
    const month = row.mint_time_utc.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
    holders.add(row.current_owner.toLowerCase());
    if (row.mint_to.toLowerCase() === row.current_owner.toLowerCase()) originalOwnerCount++;
  }
  let cumulative = 0;
  const monthlyMints = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, mints]) => {
    cumulative += mints;
    return { month, mints, cumulative };
  });
  return {
    total: records.length,
    uniqueCurrentHolders: holders.size,
    originalOwnerCount,
    originalOwnerPercent: records.length ? Math.round((originalOwnerCount / records.length) * 10000) / 100 : 0,
    monthlyMints,
    agentCount: null, // Never infer active agents from domain registrations.
  };
}

export function searchCatalog(records: readonly CatalogName[], query: string, limit = 25): CatalogName[] {
  const normalized = query.trim().toLowerCase();
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("invalid page limit");
  if (normalized.length > 67) throw new Error("query too long");
  return records.filter(row => row.name.includes(normalized)).slice(0, limit);
}
