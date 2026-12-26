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

- Migration/backfill, legacy insert sequencing, physical-delete archival, snapshot visibility before/after deletion, vault cascade cleanup, and twenty concurrent per-vault sequence allocations were exercised against disposable Cloudflare D1 databases.
- The tested query plan used the vault/sequence indexes and a `MERGE (UNION ALL)` plan, without a temporary ORDER BY B-tree. This is query-plan evidence, not a latency benchmark.
- GitHub Actions run #79 passed **166 tests** (164 Node + 2 Python regression tests; 0 failures). Synthetic tests establish logic and boundary behavior; they are not real D1 load or latency benchmarks.
- Staging Worker API integration passed authenticated vault creation/unlock, three-page snapshot pagination, exclusion of post-snapshot inserts, retention of a row deleted after the snapshot, and rejection of a tampered cursor (HTTP 400). The temporary test vault was deleted and verified absent from all six related tables; the staging workers.dev endpoint was disabled afterward.
- Production D1 migration, the `MEMORY_CURSOR_SECRET` Worker secret, and production Worker source deployment were completed on 2026-12-25. Production health returned online. The staging API test is not a production pagination end-to-end test.
- Android recall traversal remains capped at 50 pages / 5,000 records. The client now reports `status: "truncated"` and an explicit warning when this safety limit is reached; it does not claim the scan is complete.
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

## Current rollout status and remaining gates

Production D1 migration, the Worker cursor secret, and Worker source deployment have been completed. The staging API integration test passed, but production pagination endpoints have not been exercised end-to-end and Android UI pagination has not yet been runtime-tested.

Remaining gates before an APK release:
1. Run the repository test workflow against the candidate branch and review the exact result.
2. Build a signed APK using the existing signing secrets; verify package ID `com.hemanth.jarvis.next` and the signing certificate fingerprint against the installed/release identity.
3. Install/update on the target Android device without uninstalling the existing app; verify first-page load, next-page load, refresh, delete, expired/tampered cursor recovery, and locked/expired session handling.
4. Do not merge the PR or publish/install a new release without the user's separate approval.

The current edit flow still saves a replacement record and then deletes the old record in separate requests. A snapshot begun between those requests can observe both records; this remains a documented intermediate state, not an atomic edit.


### Production schema compatibility check (read-only, 2026-12-25)

The deployed Worker architecture confirms the production binding `MEMORY_DB` points to D1 database `jarvis-memory`. The following observations were made during the pre-migration review on 2026-12-25; they describe the then-current schema before migration and must not be read as the current post-migration schema:
- The existing `jarvis_memories` table has `created_at TEXT NOT NULL` and `updated_at TEXT NOT NULL`, with a foreign key to `jarvis_vaults(vault_id)` using `ON DELETE CASCADE`.
- The two existing timestamp values are stored as 12-character numeric epoch-second strings. Both rows had numeric-only timestamps, positive integral values, and no lexical-vs-numeric ordering disagreement. This is a two-row observation, not proof about all future/legacy data.
- The deployed Worker writes epoch seconds using `Math.floor(Date.now()/1000)`; the migration's `ROW_NUMBER() ORDER BY created_at ASC, memory_id ASC` is therefore consistent with the observed fixed-width numeric strings. Keep timestamp representation consistent and test mixed/legacy formats before rollout.
- The current table has the two existing updated-at indexes; no snapshot sequence column, counter, tombstone table, or trigger is installed.
- The two existing memory rows both reference a vault; no orphan was found.
- A current D1 Time Travel bookmark was retrieved read-only. It is a recovery-point identifier, not evidence that a restore has been rehearsed for production.

**Schema alignment issue to resolve before migration:** the live `jarvis_memories.created_at/updated_at` columns are TEXT, while the candidate `jarvis_memory_tombstones.created_at/updated_at` columns are declared INTEGER. SQLite can store/coerce values across affinities and the snapshot query orders by `memory_seq`, but the archive table should preferably mirror the live table's TEXT affinities, or the PR must include a targeted mixed-affinity migration/query test proving API response types remain stable. Do not infer compatibility solely from successful D1 execution.


## Native agent execution approval panel (test-only)

The Android approval panel is restored from the earlier native-client implementation and is included in the current candidate branch:

- The panel is present in `index.html`, but it is removed from non-native public web sessions. It is shown only when the Capacitor native-platform check succeeds (with localhost retained for development).
- Device identity persistence keeps the existing IndexedDB database/store/key names (`jarvis-gateway-device-v1`, `device-keys`, `active`) so an existing device identity can be reused after an app update.
- The P-256 private key is generated as non-extractable and stored locally. Enrollment copy contains only the Device ID, public key and fingerprint; the bearer token remains in memory and requires re-authentication after app restart.
- The client targets only the Test Gateway and Test Admin URLs. It does not call production agent endpoints or enable agent policies.
- Pending approvals and execution decisions are device-bound. Approve/reject still require an explicit confirmation; disabled-agent responses are shown as blocked without claiming dispatch.
- Static contract tests cover native-only visibility, test-only endpoints, key-storage continuity and disabled-agent handling. These are not a substitute for the next Galaxy A05 runtime test.

The Test Gateway deployment is present, but the restored Android panel has not yet been re-tested on the device. Do not merge this candidate, deploy agent code, or enable any agent policy until the device flow and backend behavior are reviewed separately.
