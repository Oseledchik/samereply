CREATE TABLE IF NOT EXISTS samereply_purchases (
  purchase_id TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL,
  buyer_hash TEXT,
  key_hash TEXT NOT NULL UNIQUE,
  installation_hash TEXT UNIQUE,
  refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded IN (0,1))
);
CREATE INDEX IF NOT EXISTS samereply_by_buyer ON samereply_purchases(buyer_hash,refunded);
