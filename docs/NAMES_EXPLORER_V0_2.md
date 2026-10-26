# Names Explorer v0.2 — review-only catalog foundation

Stacked on Explorer v0.1 (#17). Historical source data remains in private draft catalog PR #19.

## Offline import

After review, obtain the vetted CSV locally. Do not commit generated JSON or publish it.

```sh
npm ci
npm test
npm run build
node dist/src/catalog-import.js /private/path/ai4_names_inventory.csv /private/path/names-snapshot.json
```

The importer creates a new file with restrictive permissions and refuses to overwrite an existing file. It performs no RPC calls and requires no API key.

The snapshot contains the 976 historical records when supplied with the complete reviewed CSV, plus cumulative UTC mint counts, unique current holders and first-owner retention. Agent count is deliberately `null`. Ownership is a dated observation, not a live value.

## Release gates

- Validate the exact source CSV hash against PR #19 before import; import currently does not perform automatic checksum verification.
- Confirm Dune/UD redistribution rights before exposing individual names or snapshot contents publicly.
- Run CI, review test coverage and independently review input handling.
- Do not expose generated snapshots through the static site or a web route yet.
- New mint and transfer watchers must be added separately, with checkpointing and reorg handling.
- PR #17 and PR #19 are independent drafts; this branch does not merge either into main.
- No deployment, blockchain writes, API credentials, wallet actions or spending are authorized.

## Planned next increment

Implement an authenticated internal catalog reader with bounded pagination and separately reviewed public aggregate-only analytics, then build browser search once publication rights are resolved.
