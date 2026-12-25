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
