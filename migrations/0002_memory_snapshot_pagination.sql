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

-- Archive rows physically deleted by an older Worker. The new list query reads
-- this table together with live rows so a pre-existing snapshot remains stable.
-- This avoids updating the row being deleted from inside a BEFORE DELETE trigger.
CREATE TABLE IF NOT EXISTS jarvis_memory_tombstones (
  memory_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  iv TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  memory_seq INTEGER NOT NULL,
  deleted_seq INTEGER NOT NULL,
  FOREIGN KEY(vault_id) REFERENCES jarvis_vaults(vault_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_jarvis_memory_tombstones_vault_seq
ON jarvis_memory_tombstones (vault_id, memory_seq);

-- Older Workers insert without memory_seq. Assign a monotonically increasing
-- sequence after insert; current Workers supply it explicitly.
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

-- Older Workers issue physical DELETE statements. Copy the OLD values to an
-- archive row and let the physical delete complete. The trigger never mutates
-- the row being deleted, avoiding SQLite's undefined BEFORE DELETE behavior.
CREATE TRIGGER IF NOT EXISTS jarvis_memories_archive_before_delete
BEFORE DELETE ON jarvis_memories
WHEN EXISTS (SELECT 1 FROM jarvis_vaults WHERE vault_id = OLD.vault_id)
BEGIN
  INSERT INTO jarvis_memory_counters (vault_id, last_seq)
  VALUES (OLD.vault_id, CASE WHEN OLD.deleted_seq IS NULL THEN 1 ELSE 0 END)
  ON CONFLICT(vault_id) DO UPDATE
  SET last_seq = last_seq + CASE WHEN OLD.deleted_seq IS NULL THEN 1 ELSE 0 END;

  INSERT INTO jarvis_memory_tombstones (
    memory_id, vault_id, encrypted_payload, iv, created_at, updated_at,
    memory_seq, deleted_seq
  )
  SELECT OLD.memory_id, OLD.vault_id, OLD.encrypted_payload, OLD.iv,
         OLD.created_at, OLD.updated_at, OLD.memory_seq,
         COALESCE(OLD.deleted_seq, (
           SELECT last_seq FROM jarvis_memory_counters WHERE vault_id = OLD.vault_id
         ))
  WHERE NOT EXISTS (
    SELECT 1 FROM jarvis_memory_tombstones WHERE memory_id = OLD.memory_id
  );
END;
