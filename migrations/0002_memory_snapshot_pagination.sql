-- Snapshot-consistent Memory Power pagination.
-- Apply only after reviewing the target D1 schema and taking a backup.
ALTER TABLE jarvis_memories ADD COLUMN memory_seq INTEGER;
ALTER TABLE jarvis_memories ADD COLUMN deleted_seq INTEGER;

CREATE TABLE IF NOT EXISTS jarvis_memory_counters (
  vault_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL CHECK (last_seq >= 0),
  FOREIGN KEY(vault_id) REFERENCES jarvis_vaults(vault_id) ON DELETE CASCADE
);

WITH ranked AS (
  SELECT memory_id,
         ROW_NUMBER() OVER (PARTITION BY vault_id ORDER BY created_at ASC, memory_id ASC) AS seq
  FROM jarvis_memories
)
UPDATE jarvis_memories
SET memory_seq = (
  SELECT ranked.seq
  FROM ranked
  WHERE ranked.memory_id = jarvis_memories.memory_id
);

INSERT INTO jarvis_memory_counters (vault_id, last_seq)
SELECT vault_id, COALESCE(MAX(memory_seq), 0)
FROM jarvis_memories
GROUP BY vault_id
ON CONFLICT(vault_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jarvis_memories_vault_seq
ON jarvis_memories (vault_id, memory_seq);

CREATE INDEX IF NOT EXISTS idx_jarvis_memories_vault_seq_deleted
ON jarvis_memories (vault_id, memory_seq DESC, deleted_seq);

-- Compatibility triggers protect writes from an older Worker version during rollout.
-- New Worker inserts provide memory_seq explicitly, so the insert trigger is a no-op.
CREATE TRIGGER IF NOT EXISTS jarvis_memories_assign_seq_after_insert
AFTER INSERT ON jarvis_memories
WHEN NEW.memory_seq IS NULL
BEGIN
  INSERT INTO jarvis_memory_counters (vault_id, last_seq)
  VALUES (NEW.vault_id, 1)
  ON CONFLICT(vault_id) DO UPDATE SET last_seq = last_seq + 1;

  UPDATE jarvis_memories
  SET memory_seq = (
    SELECT last_seq FROM jarvis_memory_counters WHERE vault_id = NEW.vault_id
  )
  WHERE memory_id = NEW.memory_id;
END;

-- Older Workers issue physical DELETE statements. Convert those into tombstones
-- and cancel the physical delete so active snapshots can still read the row.
CREATE TRIGGER IF NOT EXISTS jarvis_memories_tombstone_before_delete
BEFORE DELETE ON jarvis_memories
WHEN OLD.deleted_seq IS NULL
  AND EXISTS (SELECT 1 FROM jarvis_vaults WHERE vault_id = OLD.vault_id)
BEGIN
  INSERT INTO jarvis_memory_counters (vault_id, last_seq)
  VALUES (OLD.vault_id, 1)
  ON CONFLICT(vault_id) DO UPDATE SET last_seq = last_seq + 1;

  UPDATE jarvis_memories
  SET deleted_seq = (
    SELECT last_seq FROM jarvis_memory_counters WHERE vault_id = OLD.vault_id
  )
  WHERE memory_id = OLD.memory_id;

  SELECT RAISE(IGNORE);
END;
