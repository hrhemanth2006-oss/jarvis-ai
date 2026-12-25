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


## Snapshot-consistent pagination design

The snapshot implementation uses an immutable per-vault `memory_seq` allocated with the record insert in one D1 batch. The first page captures the committed counter watermark. Every page is constrained by `memory_seq <= snapshot_seq` and ordered by `memory_seq DESC`; subsequent pages also require `memory_seq < last_memory_seq`.

Deletes are logical tombstones: `deleted_seq` is assigned from the same per-vault counter in an atomic D1 batch. A row is visible to a snapshot when `deleted_seq IS NULL OR deleted_seq > snapshot_seq`. This preserves rows deleted after the snapshot began and hides rows deleted before it. The current app's edit flow creates a replacement row and then deletes the old row, so each stored encrypted payload remains immutable.

The cursor retains the legacy `updated_at` and `memory_id` fields for old clients and adds a signed `snapshot_token`. The token is HMAC-authenticated with the active bearer session token and binds the vault, snapshot watermark, last sequence, last record ID, and session expiry. A cursor from another vault/session or a modified/expired cursor is rejected. Legacy cursors without a snapshot token remain readable during rollout, but that one traversal is explicitly marked `consistency: legacy`.

### Guarantees and limitations

- Inserts committed after the first-page watermark are excluded from that traversal.
- Deletes committed after the watermark remain visible in that traversal; earlier deletes remain hidden.
- Memory payloads are immutable in the current API. If an in-place update route is added later, it must use versioned payload rows to preserve content snapshots.
- Tombstones are retained indefinitely by this change. Do not purge them until a separately designed retention policy can prove no valid snapshot can still reference them.
- Sequence allocation and the corresponding insert/tombstone are submitted through D1 `batch()` so the counter and row mutation commit atomically. Database triggers also cover older Worker versions during rollout: legacy inserts receive a sequence, and legacy physical deletes are converted to tombstones. Vault cascade deletion is not intercepted. Gaps from deleting an unknown/already deleted ID are harmless.
- The migration file is a candidate only. It has not been applied to the production D1 database. Backfill ordering is deterministic by `created_at,memory_id`.
- Synthetic tests validate behavior, not real D1 latency or rows-visited performance.
