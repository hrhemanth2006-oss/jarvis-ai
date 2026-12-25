#!/usr/bin/env python3
"""SQLite regression for production TEXT timestamp affinity in memory tombstones."""
import json
import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "migrations" / "0002_memory_snapshot_pagination.sql"
CREATED_AT = "1766689200"
UPDATED_AT = "1766689300"


class TombstoneTimestampAffinityTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript("""
            CREATE TABLE jarvis_vaults (vault_id TEXT PRIMARY KEY);
            CREATE TABLE jarvis_memories (
                memory_id TEXT PRIMARY KEY,
                vault_id TEXT NOT NULL,
                encrypted_payload TEXT NOT NULL,
                iv TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(vault_id) REFERENCES jarvis_vaults(vault_id)
                    ON DELETE CASCADE
            );
            INSERT INTO jarvis_vaults(vault_id) VALUES ('vault-a');
            INSERT INTO jarvis_memories(
                memory_id, vault_id, encrypted_payload, iv, created_at, updated_at
            ) VALUES (
                'memory-a', 'vault-a', 'ciphertext', 'iv-value',
                '1766689200', '1766689300'
            );
        """)
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_tombstone_schema_archive_and_snapshot_json_preserve_text(self):
        columns = {
            row["name"]: row["type"].upper()
            for row in self.db.execute("PRAGMA table_info(jarvis_memory_tombstones)")
        }
        self.assertEqual(columns["created_at"], "TEXT")
        self.assertEqual(columns["updated_at"], "TEXT")

        before_delete = self.db.execute(
            "SELECT last_seq FROM jarvis_memory_counters WHERE vault_id='vault-a'"
        ).fetchone()["last_seq"]
        self.assertEqual(before_delete, 1)

        self.db.execute("DELETE FROM jarvis_memories WHERE memory_id='memory-a'")
        archived = self.db.execute("""
            SELECT created_at, updated_at,
                   typeof(created_at) AS created_type,
                   typeof(updated_at) AS updated_type
            FROM jarvis_memory_tombstones WHERE memory_id='memory-a'
        """).fetchone()
        self.assertEqual(archived["created_at"], CREATED_AT)
        self.assertEqual(archived["updated_at"], UPDATED_AT)
        self.assertEqual(archived["created_type"], "text")
        self.assertEqual(archived["updated_type"], "text")

        union_sql = """
            SELECT memory_id, created_at, updated_at
            FROM (
                SELECT memory_id, vault_id, created_at, updated_at,
                       memory_seq, deleted_seq
                FROM jarvis_memories WHERE vault_id=?
                UNION ALL
                SELECT memory_id, vault_id, created_at, updated_at,
                       memory_seq, deleted_seq
                FROM jarvis_memory_tombstones WHERE vault_id=?
            )
            WHERE memory_seq<=? AND (deleted_seq IS NULL OR deleted_seq>?)
        """
        old_snapshot = self.db.execute(
            union_sql, ("vault-a", "vault-a", before_delete, before_delete)
        ).fetchall()
        self.assertEqual(len(old_snapshot), 1)
        self.assertEqual(old_snapshot[0]["memory_id"], "memory-a")
        payload = json.loads(json.dumps(dict(old_snapshot[0])))
        self.assertIsInstance(payload["created_at"], str)
        self.assertIsInstance(payload["updated_at"], str)
        self.assertEqual(payload["created_at"], CREATED_AT)
        self.assertEqual(payload["updated_at"], UPDATED_AT)

        after_delete = self.db.execute(
            "SELECT last_seq FROM jarvis_memory_counters WHERE vault_id='vault-a'"
        ).fetchone()["last_seq"]
        self.assertEqual(after_delete, before_delete + 1)
        new_snapshot = self.db.execute(
            union_sql, ("vault-a", "vault-a", after_delete, after_delete)
        ).fetchall()
        self.assertEqual(new_snapshot, [])

    def test_live_and_archived_union_has_consistent_timestamp_json_types(self):
        self.db.execute("""
            INSERT INTO jarvis_memories(
                memory_id, vault_id, encrypted_payload, iv, created_at, updated_at
            ) VALUES ('memory-b', 'vault-a', 'ciphertext-b', 'iv-b', ?, ?)
        """, (CREATED_AT, UPDATED_AT))
        self.db.execute("DELETE FROM jarvis_memories WHERE memory_id='memory-a'")
        rows = self.db.execute("""
            SELECT created_at, updated_at FROM (
                SELECT created_at, updated_at FROM jarvis_memories
                UNION ALL
                SELECT created_at, updated_at FROM jarvis_memory_tombstones
            )
        """).fetchall()
        self.assertEqual(len(rows), 2)
        for row in rows:
            encoded = json.loads(json.dumps(dict(row)))
            self.assertIsInstance(encoded["created_at"], str)
            self.assertIsInstance(encoded["updated_at"], str)


if __name__ == "__main__":
    unittest.main(verbosity=2)
