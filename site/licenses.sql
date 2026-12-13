CREATE TABLE IF NOT EXISTS samereply_purchases (
  purchase_id TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL,
  buyer_hash TEXT,
  key_hash TEXT NOT NULL UNIQUE,
  installation_hash TEXT UNIQUE,
  refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded IN (0,1))
);
CREATE INDEX IF NOT EXISTS samereply_by_buyer ON samereply_purchases(buyer_hash,refunded);

CREATE TABLE IF NOT EXISTS samereply_promos (
  id INTEGER PRIMARY KEY,
  request_hash TEXT NOT NULL UNIQUE,
  key_hash TEXT NOT NULL UNIQUE,
  days INTEGER NOT NULL CHECK(days IN (0,7,30)),
  issued_at INTEGER NOT NULL,
  activated_at INTEGER,
  installation_hash TEXT UNIQUE,
  revoked_at INTEGER,
  CHECK((installation_hash IS NULL) = (activated_at IS NULL))
);
