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
- GitHub Actions run #72 passed **164/164 tests** (0 failures). Synthetic tests establish logic and boundary behavior; they are not real D1 load or latency benchmarks.
- The client recall traversal remains capped at 50 pages / 5,000 records.
- The current edit flow saves a replacement record and then deletes the old record in separate requests. A snapshot begun between those requests can observe both records; this is a documented intermediate database state, not an atomic edit.
- The migration `migrations/0002_memory_snapshot_pagination.sql` is a candidate and has not been applied to production. No Worker/Pages deployment or APK release was performed.

## Backup and recovery evidence

- A D1 Time Travel restore was exercised only on the disposable database `jarvis-memory-snapshot-archive-test`. A temporary probe table disappeared after restoring to a captured bookmark, while the pre-existing memory tables remained.
- This was a restore-mechanics check, **not** a production backup, production restore, or full application recovery drill.
- The disposable restore does not prove that production's database identity, retention window, permissions, bookmark, data integrity, or application-level recovery are ready.
- Before production migration, record the exact production D1 database ID, capture a pre-migration Time Travel bookmark (or verified export), record its timestamp/identifier outside the database, and confirm that the bookmark is within the account's available retention window.
- Verify the recovery point by checking its metadata and performing a restore drill on a separate staging copy. Do not test restoration by overwriting production.
- A production rollback must coordinate the Worker version with the database state. Rolling back only the Worker may leave it querying a schema it does not understand; dropping the new tables is unsafe because it destroys archived deletion history.
- After any restore, verify the expected schema, indexes, row counts, foreign keys, and representative authenticated memory reads before routing traffic back to the Worker.
- Confirm the exact current Cloudflare restore command/API and the target database's retention window at execution time; do not copy a staging database ID or bookmark into a production procedure.

## Production rollout gates

1. Identify and verify the exact production D1 database ID and binding used by the deployed JARVIS Worker.
2. Review production tables, columns, foreign keys, indexes, and row counts using read-only queries.
3. Capture and independently verify a pre-migration recovery point; record its database ID, bookmark/timestamp, retention expiry, and restoration operator/procedure.
4. Apply the migration to a production-like staging database and repeat migration, trigger, cascade, concurrency, and query-plan checks.
5. Configure a newly generated `MEMORY_CURSOR_SECRET` as a Worker secret; verify its length without printing or logging its value.
6. Deploy the Worker only after the schema and secret are ready, with a tested rollback plan that coordinates Worker and D1 versions.
7. Verify health, authenticated first-page and subsequent-page reads, legacy-client compatibility, insert/delete behavior, and error handling.
8. Only then consider the Android APK rollout, preserving package ID `com.hemanth.jarvis.next` and the existing signing certificate.

No production migration, secret configuration, deployment, or APK release is authorized or performed by this review.


### Production schema compatibility check (read-only, 2026-12-25)

The deployed Worker architecture confirms the production binding `MEMORY_DB` points to D1 database `jarvis-memory`. Read-only inspection of that exact binding found:
- The existing `jarvis_memories` table has `created_at TEXT NOT NULL` and `updated_at TEXT NOT NULL`, with a foreign key to `jarvis_vaults(vault_id)` using `ON DELETE CASCADE`.
- The two existing timestamp values are stored as 12-character numeric epoch-second strings. Both rows had numeric-only timestamps, positive integral values, and no lexical-vs-numeric ordering disagreement. This is a two-row observation, not proof about all future/legacy data.
- The deployed Worker writes epoch seconds using `Math.floor(Date.now()/1000)`; the migration's `ROW_NUMBER() ORDER BY created_at ASC, memory_id ASC` is therefore consistent with the observed fixed-width numeric strings. Keep timestamp representation consistent and test mixed/legacy formats before rollout.
- The current table has the two existing updated-at indexes; no snapshot sequence column, counter, tombstone table, or trigger is installed.
- The two existing memory rows both reference a vault; no orphan was found.
- A current D1 Time Travel bookmark was retrieved read-only. It is a recovery-point identifier, not evidence that a restore has been rehearsed for production.

**Schema alignment issue to resolve before migration:** the live `jarvis_memories.created_at/updated_at` columns are TEXT, while the candidate `jarvis_memory_tombstones.created_at/updated_at` columns are declared INTEGER. SQLite can store/coerce values across affinities and the snapshot query orders by `memory_seq`, but the archive table should preferably mirror the live table's TEXT affinities, or the PR must include a targeted mixed-affinity migration/query test proving API response types remain stable. Do not infer compatibility solely from successful D1 execution.
