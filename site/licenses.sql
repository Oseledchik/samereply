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

CREATE TABLE IF NOT EXISTS samereply_subscriptions (
  id TEXT PRIMARY KEY,
  buyer_hash TEXT,
  key_hash TEXT NOT NULL UNIQUE,
  installation_hash TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS samereply_subscriber ON samereply_subscriptions(buyer_hash);

CREATE TABLE IF NOT EXISTS samereply_months (
  purchase_id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  paid_at INTEGER NOT NULL,
  refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded IN (0,1))
);
CREATE INDEX IF NOT EXISTS samereply_months_paid ON samereply_months(subscription_id,paid_at);

-- Shared promo words for bloggers. Each use is an ordinary row in samereply_promos.
CREATE TABLE IF NOT EXISTS samereply_words (
  word TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  days INTEGER NOT NULL CHECK(days IN (7,30)),
  until INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  stopped_at INTEGER
);
CREATE TABLE IF NOT EXISTS samereply_word_uses (
  request_hash TEXT PRIMARY KEY,
  word TEXT NOT NULL
);
