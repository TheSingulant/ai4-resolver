# .ai4 Names Inventory: Reconciliation (Names Catalog v0.2, issue #18)

Prepared 2026-10-25 (15:06 PDT). Mint backfill added 2026-10-25 (evening PDT). Read-only. No Dune credits spent, no chain writes. The only key used is a free-tier Etherscan API V2 key (never stored or logged).

## Result

- 976 unique second-level .ai4 names recovered, all on Polygon UNS registry `0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f`.
- 937 from the cached Dune result of public query 6005851 (execution `01M2NEZ311HBFS10JXTZVD8JQD`, generated 2026-09-16T15:57:10Z = 2026-09-16 08:57:10 PDT).
- 39 minted after that snapshot, recovered from Polygon `NewURI` event logs via a free public RPC (first 2026-09-17T19:28:55Z, last 2026-10-25T14:41:18Z = 07:41:18 PDT).
- 976 equals the independent `api.thesingulant.ai/v1/ai4/metrics` supply (976 as of block 96,172,981, 2026-10-25T21:47:23Z = 14:47:23 PDT).

## Sources

| Source | Access | Outcome |
|---|---|---|
| Dune query 8020149 (the spec's query) | public GraphQL `FindQuery` | `not_authorized: You are not authorized to view this query`; page shows "This query is private or doesn't exist" |
| Dune dashboard toysoldi3rr/ud-ai4-snapshot (id 194295, public) | public GraphQL + `/public/execution` (cached results, no run) | 2 widgets: query 6005850 (count = 937) and 6005851 (per-name list, 937 rows, column `domain` only) |
| Polygon RPC `polygon-bor-rpc.publicnode.com` | `eth_getLogs`, `eth_call`, read-only | NewURI + mint Transfer logs for blocks 93,874,000 to 96,173,225; ownerOf for all 976 |
| UD metadata API `api.unstoppabledomains.com/metadata/{name}` | unauthenticated GET | 976/976 HTTP 200, name/tokenId/namehash match |
| Etherscan API V2, chainid=137 (free tier) | `logs/getLogs` from block 0, `proxy/eth_getTransactionByHash` | mint Transfer + NewURI for all 976; raw in `raw/etherscan_polygon_mint_logs/` (key redacted) |

## Dune SQL (query 6005851, as published, version 3)

Unions `uri` from `unstoppabledomains_polygon.UNSRegistry_evt_NewURI`, `unstoppabledomains_base.UNSRegistry_evt_NewURI`, `unstoppable_domains_sonic.unsregistry_evt_newuri` and Solana `uns_sol_call_mint_sld`, keeps names whose last label is `.ai4`, `GROUP BY 1 ORDER BY 1 DESC`. Output is per-name but contains only `domain` (no token id, mint time, tx, minter). Query 6005850 counts mint Transfers joined to NewURI across the same chains (937). Full SQL is in `raw/dune_findquery_6005851_6005850.json`. A draft per-name SQL with mint fields is in `draft_per_name.sql` (NOT run: would spend credits).

## Method

1. Rendered the public dashboard in headless Chrome and paged the cached result (38 pages x 25, offsets 0..925). 937 rows, 937 unique, single execution id, row count equals `total_row_count`.
2. Scanned Polygon UNS `NewURI` and `Transfer(from=0x0)` logs over the public RPC's retained window (it refuses older blocks: "Archive requests require a personal token"). Contiguous coverage 93,874,000 (2026-09-15T23:47:13Z) to 96,173,225 (2026-10-25T21:53:29Z), starting before the Dune snapshot. 4,347 NewURI events, 39 end in `.ai4`, none present in the Dune list (no overlap, no gap).
3. For every name: lowercase, recompute UNS namehash (ENS-style keccak), token_id = uint256(namehash). Verified against `architect.ai4` known namehash.
4. For the 39 window names, the NewURI log tokenId equals the recomputed namehash (39/39) and each has exactly one mint Transfer in the same tx.
5. For all 976: `ownerOf(token_id)` on chain returned a non-zero owner (block range 96,173,225 to 96,173,596), and UD metadata returned the same name, tokenId and namehash.

## Counts (kept separate)

| Measure | Value | Note |
|---|---|---|
| Rows exported from Dune | 937 | cache 2026-09-16 |
| Post-snapshot mints recovered on chain | 39 | 23 in Sep, 16 in Oct |
| Unique readable names (cumulative SLD mints) | 976 | dedup by chain + token id; 0 duplicates; first mint 2025-10-23 |
| Current registrations (ownerOf exists) | 976 | no burns detected among these |
| Distinct current owners | 208 | 207 excluding UD MintingManager `0x7be8...ec26` |
| Names held by MintingManager | 2 | amb.ai4, hav.ai4 |
| Invalid / non-normalized records | 0 | all `[a-z0-9-]+.ai4`, level 2, no uppercase, no punycode |
| Namehash mismatches | 0 | |
| Actual AI agents | not determined | registration is not agent evidence; records set on 12/976 per metrics API |
| Non-Polygon .ai4 names | 0 | every name resolves on the Polygon registry |

## Mint backfill (Etherscan API V2, Polygon)

Method: for each of the 976 names, two free `getLogs` calls on UNSRegistry `0xa9a6A3626993D487d2Dbda3173cf58cA1a9D9e9f`, fromBlock 0 to latest, filtered by tokenId (namehash): (a) ERC721 `Transfer` with topic1 = 0x0 (mint) and topic3 = tokenId, (b) `NewURI` with topic1 = tokenId. The earliest mint Transfer (block, logIndex) gives `mint_time_utc`, `mint_block`, `mint_tx_hash` and `mint_to` (first recipient). `minter` is the `from` of that tx via `eth_getTransactionByHash`. Rate kept under 3 calls/sec (about 1.4/sec). 2,929 responses saved unmodified except key redaction, listed in `raw/SHA256SUMS`. One NewURI call (re.ai4) returned an Etherscan server-busy error; its raw response is kept as `re.ai4__newuri__attempt1_server_error.json` and the retry succeeded.

Checks: every mint log topic3 equals the recomputed namehash; every name has exactly one mint Transfer; every NewURI log is in the mint tx and its uri equals the name (976/976).

| Measure | Value |
|---|---|
| Names needing backfill | 937 |
| Resolved | 937 |
| Unresolved | 0 |
| 39 RPC-dated names re-checked | 39/39 identical (time, block, tx, recipient) |
| Dune 8020149 partial cached rows (25) | 25/25 identical `minted_at` |
| Mismatches | 0 |
| Mint date range | 2025-10-23T14:39:37Z (bitcoinhq.ai4, 2025-10-23 07:39:37 PDT) to 2026-10-25T14:41:18Z (2026-10-25 07:41:18 PDT) |
| Distinct first recipients | 203 |
| Distinct mint tx senders (`minter`) | 610 (never equal to the first recipient) |
| Names still held by first recipient | 872 of 976 |

All 937 Dune names were minted before the Dune snapshot (latest 2026-09-13T00:30:30Z) and all 39 RPC names after it, so the two sources do not overlap. Ordering by mint block, the 972nd mint is at block 96,052,949 and the 974th is animaltrial.ai4 at 96,065,479, consistent with the earlier checkpoints.

Mints per month (UTC):

| Month | Mints |
|---|---|
| 2025-10 | 263 |
| 2025-11 | 179 |
| 2025-12 | 60 |
| 2026-01 | 32 |
| 2026-02 | 57 |
| 2026-03 | 133 |
| 2026-04 | 11 |
| 2026-05 | 26 |
| 2026-06 | 13 |
| 2026-07 | 61 |
| 2026-08 | 94 |
| 2026-09 | 31 |
| 2026-10 | 16 |
| Total | 976 |

## Gap vs 974

974 is a point-in-time supply, not holders. Using mint blocks: 937 (Dune) + 35 window mints reach 972 by block 96,060,945 (matches the earlier live strip "972"), and 974 is reached at block 96,065,479 (animaltrial.ai4, 2026-10-24T00:59:50Z = 2026-10-23 17:59:50 PDT). Two more since then gives 976. "207 holders" must not be read as registrations.

## Limits and discrepancies

- Mint fields are now filled for all 976 names from Etherscan V2 logs (see Mint backfill). `minter` is the tx sender, which may be a relayer, not the registrant.
- Completeness of the 937 rests on Dune's decoded tables; it is corroborated by the independent metrics API total (976) and by the 972/974 checkpoints, and per-name mint logs now exist for all 976. This does not prove no other .ai4 name exists; a full registry-wide scan was not done.
- Query 8020149 remains unread (private or deleted). Its owner must share it or make it public.
- `current_owner` is a live ownerOf read, not a historical owner list.
- Redistribution rights for Dune-derived output and UD metadata are not confirmed. Keep private until confirmed (issue #18).

## Timestamps

- Dune cache generated: 2026-09-16T15:57:10Z (08:57:10 PDT)
- Chain scan head: block 96,173,225, 2026-10-25T21:53:29Z (14:53:29 PDT)
- Etherscan backfill fetched: 2026-10-25 evening PDT (per-file `fetched_at_utc` in raw)
- ownerOf checks: blocks 96,173,225 to 96,173,596 (about 2026-10-25 14:53 to 15:06 PDT)
