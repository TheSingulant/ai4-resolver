# EXEC SUMMARY: .ai4 Names Inventory

- Recovered 976 unique .ai4 names (all Polygon UNS), as actual names in `ai4_names_inventory.csv`.
- Complete as of block 96,173,225 (2026-10-25 14:53 PDT): count equals the independent metrics API supply (976) and the prior 972 and 974 checkpoints reconcile by mint block.
- 937 names came from the public cached Dune result (query 6005851, 2026-09-16); 39 later mints came from free Polygon NewURI logs. Every name was verified by recomputed namehash, on-chain ownerOf and UD metadata.
- 974 and 207 are different things: 974 was supply on 2026-10-23 PDT; 207 is distinct current holders excluding MintingManager (208 including it).
- Spec query 8020149 is private or deleted (Dune returns not_authorized). No credits were spent.
- Mint backfill: mint time, tx, first recipient and tx sender now filled for all 976 (937 resolved via free Etherscan V2 Polygon logs, 0 unresolved, 0 mismatches vs the 39 RPC-dated names and the 25 cached Dune 8020149 rows). Mints span 2025-10-23 to 2026-10-25; peak month 2025-10 (263).
- Separate metrics: cumulative mints 976; current registrations 976; unique holders 208 (207 excl. MintingManager); AI agents not determined.
- Gaps: agent status not assessed; redistribution rights unconfirmed.

## Next step for Names Explorer v0.2

1. Use this CSV as the seed catalog, keyed by chain + token_id.
2. Add an incremental Polygon NewURI watcher from block 96,173,226 so new mints append automatically.
3. Confirm data rights before any public listing.
