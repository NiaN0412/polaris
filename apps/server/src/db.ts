import { DatabaseSync } from 'node:sqlite';
import type { EdgeState } from '@polaris/core';

export type Db = ReturnType<typeof openDb>;

export function openDb(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS edge_state (
      id          TEXT PRIMARY KEY,
      status      TEXT NOT NULL CHECK (status IN ('open', 'closed')),
      verified_at REAL NOT NULL
    );
  `);

  const all = db.prepare('SELECT id, status, verified_at FROM edge_state');
  const upsert = db.prepare(`
    INSERT INTO edge_state (id, status, verified_at) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, verified_at = excluded.verified_at
  `);

  return {
    edgeStates(): Record<string, EdgeState> {
      const out: Record<string, EdgeState> = {};
      for (const r of all.all() as { id: string; status: EdgeState['status']; verified_at: number }[]) {
        out[r.id] = { status: r.status, verifiedAt: r.verified_at };
      }
      return out;
    },
    setEdgeState(id: string, s: EdgeState) {
      upsert.run(id, s.status, s.verifiedAt);
    },
    close: () => db.close(),
  };
}
