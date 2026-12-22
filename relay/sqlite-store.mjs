import { DatabaseSync } from 'node:sqlite';
import { PACKETS_PER_SECOND } from './core.mjs';

const endpoint = () => ({ id: null, at: 0, tokens: PACKETS_PER_SECOND });

// One local relay instance owns the file and its connection IDs. A restart keeps
// the rate counters and clears routes to sockets that no longer exist.
export function openRelayStore(path, { now = Date.now } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS relay_routes (
      pair TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      expires INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS relay_routes_expires ON relay_routes(expires);
  `);
  const read = db.prepare('SELECT state FROM relay_routes WHERE pair = ?');
  const write = db.prepare(`
    INSERT INTO relay_routes VALUES (?, ?, ?)
    ON CONFLICT(pair) DO UPDATE SET state = excluded.state, expires = excluded.expires
  `);
  const prune = db.prepare('DELETE FROM relay_routes WHERE expires <= ?');
  const reset = db.prepare(`
    UPDATE relay_routes
    SET state = json_set(state, '$.desktop.id', NULL, '$.mobile.id', NULL), expires = ?
    WHERE expires IS NULL
  `);
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  transaction(() => {
    const time = now();
    reset.run(time + 1_000);
    prune.run(time);
  });
  return {
    update(pair, mutate) {
      return transaction(() => {
        const time = now();
        prune.run(time);
        const row = read.get(pair);
        const state = row ? JSON.parse(row.state) : { desktop: endpoint(), mobile: endpoint() };
        const result = mutate(state);
        const expires = state.desktop.id === null && state.mobile.id === null
          ? Math.max(time, state.desktop.at, state.mobile.at) + 1_000
          : null;
        write.run(pair, JSON.stringify(state), expires);
        return result;
      });
    },
    close() { db.close(); },
  };
}
