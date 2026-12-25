# Memory pagination performance review

## Query shape

The authenticated list endpoint runs a vault-scoped keyset query:

```sql
SELECT memory_id, encrypted_payload, iv, created_at, updated_at
FROM jarvis_memories
WHERE vault_id = ?
  AND (updated_at < ? OR (updated_at = ? AND memory_id < ?))
ORDER BY updated_at DESC, memory_id DESC
LIMIT ?;
```

The first page omits the cursor predicate. The endpoint requests at most 101 rows for a 100-row page so it can determine whether a next page exists. It does not use OFFSET pagination.

## Index candidate

The query's leading equality predicate and ordered cursor columns suggest this composite index:

```sql
CREATE INDEX IF NOT EXISTS idx_jarvis_memories_vault_updated_memory
ON jarvis_memories (vault_id, updated_at DESC, memory_id DESC);
```

This is a candidate, not a verified production migration. The repository review did not locate the D1 schema/migration source or a trustworthy inventory of indexes already installed on the bound database. Do not execute this SQL against production until the current schema and duplicate indexes have been inspected and a migration is reviewed.

## Required D1 verification before migration

1. Inspect `PRAGMA index_list('jarvis_memories')` and `PRAGMA index_info('<index_name>')` to avoid redundant indexes.
2. Capture `EXPLAIN QUERY PLAN` for both first-page and cursor-page SELECT statements using representative bound values.
3. Confirm the plan uses an index with `vault_id` as the leading key and supports the requested order; check whether SQLite reports a temporary B-tree for ORDER BY.
4. Compare query latency and rows visited at small, medium, and large vault sizes.
5. If needed, add a versioned D1 migration, apply it first to a non-production database, and re-run the query-plan and latency checks before production rollout.

## Operational notes

- Keyset pagination is preferable to OFFSET for deep pages, but concurrent inserts/updates can move rows relative to the cursor. The current cursor is based on `updated_at,memory_id`; tests cover stable ordering and complete traversal over a static dataset, not snapshot isolation during concurrent writes.
- The client recall path intentionally caps work at 50 pages (5,000 records). This is a safety bound, not unlimited retrieval.
- No D1 schema mutation or production database command was executed as part of this review.


## Synthetic scale and concurrency test coverage

The test suite now traverses deterministic synthetic datasets of 100, 1,000, and 5,000 records using 100-row pages. It asserts complete traversal, unique IDs, expected page counts, and a bounded 101-row fetch limit. These are correctness tests over an in-memory D1 mock; they are not real D1 latency or rows-visited benchmarks.

Two concurrency characterization tests make the current cursor semantics explicit:

- A newly inserted newest record is not included in an already-started cursor walk.
- Updating a record already returned on an earlier page can move its mutable `updated_at` behind the cursor and cause it to appear again.

These results confirm that keyset pagination is not a consistent snapshot under concurrent writes. If snapshot-consistent traversal becomes a requirement, introduce an immutable ordering/version boundary or a snapshot token in a separately reviewed design; do not infer snapshot isolation from the cursor.
