-- DRAFT ONLY. NOT RUN (running would consume Dune credits; not authorized).
-- Per-name .ai4 SLD inventory on Polygon UNS with mint metadata.
SELECT
  n.uri                              AS name,
  CAST(n.tokenId AS VARCHAR)         AS token_id,
  n.evt_block_time                   AS mint_time,
  n.evt_block_number                 AS mint_block,
  n.evt_tx_hash                      AS mint_tx_hash,
  t."to"                             AS mint_to
FROM unstoppabledomains_polygon.UNSRegistry_evt_NewURI AS n
LEFT JOIN unstoppabledomains_polygon.UNSRegistry_evt_Transfer AS t
  ON t.tokenId = n.tokenId
 AND t."from" = 0x0000000000000000000000000000000000000000
 AND t.evt_tx_hash = n.evt_tx_hash
WHERE lower(n.uri) LIKE '%.ai4'
  AND cardinality(split(n.uri, '.')) = 2
ORDER BY n.evt_block_number, n.evt_index
