-- TOWNHALL member types (CHG-TOWNHALL-20261230-MEMBERTYPES). Additive only: five new tables. NOT applied by this change; the code works as before until it is.
--   member_types        one row for each CHECK of a person's type and its proof (the newest row of a person is the one in force). Never edited.
--   member_type_cancels a proxy entry that was taken back. A new row, never an edit.
--   member_type_rules   which types may vote on a list (the others may only attend).
--   att_team            the people the Organizer lets mark attendance. They are not Organizer or co-organizer and open nothing else.
-- Way back: migrations-down/0035_member_types.down.sql
CREATE TABLE member_types (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  society_id   TEXT NOT NULL REFERENCES societies(id),
  voter_id     TEXT NOT NULL,
  type         INTEGER NOT NULL CHECK (type BETWEEN 1 AND 7),
  proof_doc_id TEXT NOT NULL DEFAULT '',                                   -- a document already kept with the record (voter_docs)
  proof_ref    TEXT NOT NULL DEFAULT '' CHECK (length(proof_ref) <= 200),  -- or where the paper is kept
  appointed_by TEXT NOT NULL DEFAULT '',                                   -- types 5 and 6: the owner's record on the same home
  scope_kind   TEXT NOT NULL DEFAULT '' CHECK (scope_kind IN ('', 'meeting', 'election')),
  scope_id     TEXT NOT NULL DEFAULT '',                                   -- proxies: the one meeting or election
  valid_until  TEXT NOT NULL DEFAULT '',                                   -- proxies: the last day it counts, YYYY-MM-DD
  checked_by   TEXT NOT NULL,
  checked_at   INTEGER NOT NULL,
  CHECK (proof_doc_id <> '' OR proof_ref <> ''),
  CHECK (type < 5 OR (scope_id <> '' AND valid_until <> '')),
  CHECK ((type IN (5, 6)) = (appointed_by <> ''))
);
CREATE INDEX idx_member_types ON member_types(society_id, voter_id, id);

CREATE TABLE member_type_cancels (
  check_id     INTEGER PRIMARY KEY REFERENCES member_types(id),
  society_id   TEXT NOT NULL,
  cancelled_by TEXT NOT NULL,
  cancelled_at INTEGER NOT NULL
);

CREATE TABLE member_type_rules (
  society_id TEXT PRIMARY KEY REFERENCES societies(id),
  vote_types TEXT NOT NULL CHECK (json_valid(vote_types)),
  set_by     TEXT NOT NULL,
  set_at     INTEGER NOT NULL
);

CREATE TABLE att_team (
  society_id TEXT NOT NULL REFERENCES societies(id),
  email      TEXT NOT NULL COLLATE NOCASE,
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  removed_at INTEGER,
  PRIMARY KEY (society_id, email)
);

-- the type (and, for a proxy, the appointment) the Organizer gave when naming someone with no checked type for one home in one vote
CREATE TABLE member_type_picks (
  poll_id     TEXT NOT NULL,
  society_id  TEXT NOT NULL REFERENCES societies(id),
  flat_key    TEXT NOT NULL,
  email       TEXT NOT NULL COLLATE NOCASE,
  type        INTEGER NOT NULL CHECK (type BETWEEN 1 AND 7),
  appointment TEXT NOT NULL DEFAULT '' CHECK (length(appointment) <= 200),
  set_by      TEXT NOT NULL,
  set_at      INTEGER NOT NULL,
  PRIMARY KEY (poll_id, flat_key),
  CHECK (type < 5 OR appointment <> '')
);

-- the checks only grow; rows go only when the whole list is erased
CREATE TRIGGER trg_member_types_no_update BEFORE UPDATE ON member_types BEGIN SELECT RAISE(ABORT, 'member type checks are append-only'); END;
CREATE TRIGGER trg_member_types_no_delete BEFORE DELETE ON member_types
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'member type checks are append-only'); END;
CREATE TRIGGER trg_member_type_cancels_no_update BEFORE UPDATE ON member_type_cancels BEGIN SELECT RAISE(ABORT, 'member type checks are append-only'); END;
CREATE TRIGGER trg_member_type_cancels_no_delete BEFORE DELETE ON member_type_cancels
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'member type checks are append-only'); END;
