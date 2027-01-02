-- Project TOWNHALL (voter-list). 2 Jan 2027. A fee can now be for the voter list, for one meeting or for one election, so the
-- order's purpose may be any of the three. SQLite cannot change a CHECK, so the table is copied (the same way as 0008).
-- used_for_version keeps the id of what the payment was used for (a frozen list, a meeting or an election).
PRAGMA foreign_keys = ON;

CREATE TABLE orders_new (
  id             TEXT PRIMARY KEY,
  society_id     TEXT NOT NULL REFERENCES societies(id),
  purpose        TEXT NOT NULL CHECK (purpose IN ('save_version_1','meeting','election')),
  amount_paise   INTEGER NOT NULL CHECK (amount_paise > 0),
  currency       TEXT NOT NULL DEFAULT 'INR',
  status         TEXT NOT NULL CHECK (status IN ('created','paid')),
  test           INTEGER NOT NULL DEFAULT 1 CHECK (test IN (0,1)),
  created_by     TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  paid_at        INTEGER,
  used_for_version TEXT,
  rzp_order_id   TEXT,
  rzp_key_id     TEXT,
  rzp_payment_id TEXT,
  CHECK (test = 1 OR status = 'created' OR (rzp_payment_id IS NOT NULL AND rzp_order_id IS NOT NULL))
);
INSERT INTO orders_new SELECT id, society_id, purpose, amount_paise, currency, status, test, created_by, created_at, paid_at, used_for_version, rzp_order_id, rzp_key_id, rzp_payment_id FROM orders;
DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;
CREATE UNIQUE INDEX uq_order_open ON orders(society_id, purpose) WHERE used_for_version IS NULL;
CREATE UNIQUE INDEX uq_order_rzp ON orders(rzp_order_id) WHERE rzp_order_id IS NOT NULL;
