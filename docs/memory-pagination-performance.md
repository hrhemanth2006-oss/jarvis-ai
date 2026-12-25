# Memory pagination review

## Current snapshot query

The authenticated list endpoint uses an immutable, per-vault sequence watermark. The first page reads the vault counter as `snapshot_seq`; subsequent pages use the signed cursor's watermark and last sequence.

```sql
SELECT memory_id, encrypted_payload, iv, created_at, updated_at, memory_seq
FROM (
  SELECT memory_id, vault_id, encrypted_payload, iv, created_at, updated_at,
         memory_seq, deleted_seq
  FROM jarvis_memories
  WHERE vault_id = ?
  UNION ALL
  SELECT memory_id, vault_id, encrypted_payload, iv, created_at, updated_at,
         memory_seq, deleted_seq
  FROM jarvis_memory_tombstones
  WHERE vault_id = ?
)
WHERE memory_seq <= ?
  AND (deleted_seq IS NULL OR deleted_seq > ?)
  -- Later pages additionally use: AND memory_seq < ?
ORDER BY memory_seq DESC
LIMIT ?;
```

The endpoint requests `page_size + 1` rows (maximum page size 100) to determine whether another page exists. It does not use OFFSET pagination. The live/archive UNION preserves visibility for snapshots that began before a legacy Worker physically deleted a row.

## Cursor integrity and binding

- `snapshot_token` is HMAC-SHA-256 signed with the server-only Worker secret `MEMORY_CURSOR_SECRET`. It is **not** signed with the bearer token.
- The signed payload binds the vault ID, SHA-256 hash of the authenticated session token, snapshot watermark, last sequence, last memory ID, and session expiry.
- The secret must contain at least 32 UTF-8 bytes. If it is missing or too short, snapshot list requests fail closed with HTTP 503.
- The bearer token is still used for normal request authentication. It is not the cursor-signing key.
- Legacy cursors without a snapshot token are temporarily supported through the old `updated_at,memory_id` keyset path and are marked `consistency: legacy`.

Rotating `MEMORY_CURSOR_SECRET` invalidates outstanding snapshot cursors; clients must reload the list. Never place the secret in source control, app configuration, browser code, or public build artifacts.

## Sequence and deletion model

Each vault has a monotonic `memory_seq` counter. Current Worker inserts and logical deletes allocate the sequence and perform the corresponding row mutation in one D1 `batch()`. The first page captures the committed counter as its watermark.

A row is visible to a snapshot when `memory_seq <= snapshot_seq` and `deleted_seq IS NULL OR deleted_seq > snapshot_seq`. Therefore, inserts after the watermark are excluded, deletes after the watermark remain visible, and deletes at or before the watermark are hidden.

Migration triggers support older Worker versions during rollout:
- Legacy inserts without `memory_seq` receive a sequence.
- Legacy physical deletes are copied to `jarvis_memory_tombstones` before the delete completes. The trigger does not mutate the row being deleted.
- Vault cascade deletion removes associated counters and archive rows.

Tombstones are retained indefinitely. Do not purge them until a separately reviewed retention policy can prove that no valid snapshot cursor can reference them.

## Validation evidence and limits

- Migration/backfill, legacy insert sequencing, physical-delete archival, snapshot visibility before/after deletion, and vault cascade cleanup were exercised against a separate disposable Cloudflare D1 database. Production D1 was not changed.
- Twenty concurrent D1 insert batches completed with unique per-vault sequence values in that disposable database.
- The tested query plan used the vault/sequence indexes and a `MERGE (UNION ALL)` plan, without a temporary ORDER BY B-tree. This is query-plan evidence, not a latency benchmark.
- GitHub Actions run #68 passed 162/162 tests. Synthetic tests establish logic and boundary behavior; they are not real D1 load or latency benchmarks.
- The client recall traversal remains capped at 50 pages / 5,000 records.
- The current edit flow saves a replacement record and then deletes the old record in separate requests. A snapshot begun between those requests can observe both records; this is a documented intermediate database state, not an atomic edit.
- The migration `migrations/0002_memory_snapshot_pagination.sql` is a candidate and has not been applied to production. No Worker/Pages deployment or APK release was performed.

## Production rollout gates

1. Review the target production D1 schema, foreign keys, existing indexes, and current row counts; take and verify a backup.
2. Apply the migration to a production-like staging database and repeat migration, trigger, cascade, and query-plan checks.
3. Configure a newly generated `MEMORY_CURSOR_SECRET` as a Worker secret; verify its length without printing or logging its value.
4. Deploy the Worker only after the schema and secret are ready, with a rollback plan that accounts for the schema being forward-only.
5. Verify health, authenticated first-page and subsequent-page reads, legacy-client compatibility, insert/delete behavior, and error handling.
6. Only then consider the Android APK rollout, preserving the existing package ID and signing certificate.

No production migration, secret configuration, deployment, or APK build is authorized or performed by this review.
