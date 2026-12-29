-- TOWNHALL secret voting by emailed link (agenda points of a meeting, and elections). Dark with Meetings and Elections: nothing answers unless the flag of that product is "1".
-- Additive only. Apply before the code.
--
-- How the vote stays secret:
--   * pl_voters is the published list of who was allowed to vote: one line for each flat or house (PRIMARY KEY poll, flat).
--   * pl_voted says WHICH FLAT has voted, once. No time, no choice, no link to a ballot.
--   * pl_ballots says WHAT was chosen: a random id, the question, a weight and the choice sealed with a key the database does not hold. No voter, no flat, no time, no row number.
--   * pl_pdfs holds each voter's printable ballot for 24 hours, sealed with a key that exists only in the link mailed to that voter. No voter column.
--   * activity_log records date and time, the action, the email ID and the IP address of every change. It never holds a choice.

CREATE TABLE pl_polls (
  id                    TEXT PRIMARY KEY,
  society_id            TEXT NOT NULL REFERENCES societies(id),
  kind                  TEXT NOT NULL CHECK (kind IN ('meeting', 'election')),
  ref_id                TEXT NOT NULL,                                   -- the meeting or the election
  title                 TEXT NOT NULL,
  opens_at              INTEGER NOT NULL,                                -- voting from (UTC ms)
  closes_at             INTEGER NOT NULL,                                -- voting to
  state                 TEXT NOT NULL DEFAULT 'set' CHECK (state IN ('set', 'open')),
  attendance_session_id TEXT NOT NULL,
  majorities_json       TEXT NOT NULL DEFAULT '{}',
  pub_id                TEXT,                                            -- the final voter list, pinned when voting is opened
  weight_mode           TEXT CHECK (weight_mode IN ('equal', 'unequal')),
  questions_json        TEXT,                                            -- what is asked, fixed when voting is opened
  seal_salt             TEXT NOT NULL,
  opened_at             INTEGER,
  opened_by             TEXT,                                            -- private code of the Organizer who opened it
  results_json          TEXT,                                            -- written once, by the software, after voting ends
  results_at            INTEGER,
  source_version        INTEGER NOT NULL DEFAULT 0,                      -- the meeting notice the agenda came from: a new notice needs a new vote
  created_by            TEXT NOT NULL,
  created_at            INTEGER NOT NULL,
  UNIQUE (society_id, kind, ref_id, source_version),
  CHECK (closes_at > opens_at)
);
-- once voting is opened nothing about the vote changes; only the result is written, once
CREATE TRIGGER trg_pl_polls_fixed BEFORE UPDATE OF society_id, kind, ref_id, title, opens_at, closes_at, state, attendance_session_id, majorities_json, pub_id, weight_mode, questions_json, seal_salt, opened_at, opened_by, source_version ON pl_polls
WHEN OLD.state = 'open'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Voting has been opened. It cannot be changed.::end'); END;
CREATE TRIGGER trg_pl_polls_result_once BEFORE UPDATE OF results_json, results_at ON pl_polls
WHEN OLD.results_json IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'guard_failed:The result is final.::end'); END;

-- the code emailed to the Organizer to open voting by hand
CREATE TABLE pl_codes (
  poll_id    TEXT PRIMARY KEY REFERENCES pl_polls(id),
  email      TEXT NOT NULL COLLATE NOCASE,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pl_voters (
  poll_id      TEXT NOT NULL REFERENCES pl_polls(id),
  flat_key     TEXT NOT NULL,
  unit         TEXT NOT NULL,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL COLLATE NOCASE,
  weight_milli INTEGER NOT NULL CHECK (weight_milli > 0),
  link_hash    TEXT UNIQUE,                                              -- a hash of the unique ID in the voter's link, never the ID
  sent_at      INTEGER,
  tried_at     INTEGER,                                                  -- the last attempt to mail the link: those never tried go first
  added_at     INTEGER NOT NULL,
  PRIMARY KEY (poll_id, flat_key)
);

-- the Organizer's own decision for one home in one vote, made before voting is opened: who votes (the first marked present, a named voter, a proxy, or nobody) and, if wished, the weight
CREATE TABLE pl_choices (
  poll_id      TEXT NOT NULL REFERENCES pl_polls(id),
  flat_key     TEXT NOT NULL,
  unit         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('first', 'voter', 'proxy', 'none')),
  name         TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  weight_milli INTEGER CHECK (weight_milli IS NULL OR weight_milli > 0),
  set_by       TEXT NOT NULL,
  set_at       INTEGER NOT NULL,
  PRIMARY KEY (poll_id, flat_key),
  CHECK (kind NOT IN ('voter', 'proxy') OR email LIKE '%_@_%._%')
);
CREATE TRIGGER trg_pl_choices_open_i BEFORE INSERT ON pl_choices WHEN (SELECT state FROM pl_polls WHERE id = NEW.poll_id) <> 'set'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Voting has been opened. It cannot be changed.::end'); END;
CREATE TRIGGER trg_pl_choices_open_u BEFORE UPDATE ON pl_choices WHEN (SELECT state FROM pl_polls WHERE id = OLD.poll_id) <> 'set'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Voting has been opened. It cannot be changed.::end'); END;

-- voters the Organizer added to an election after its notice (the owner's rule: possible until voting is opened). Each is a line of a later final voter list, kept as it was when added.
CREATE TABLE pl_added (
  poll_id      TEXT NOT NULL REFERENCES pl_polls(id),
  flat_key     TEXT NOT NULL,
  unit         TEXT NOT NULL,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL COLLATE NOCASE CHECK (email LIKE '%_@_%._%'),
  weight_milli INTEGER NOT NULL CHECK (weight_milli > 0),
  added_by     TEXT NOT NULL,
  added_at     INTEGER NOT NULL,
  PRIMARY KEY (poll_id, flat_key, email)
);
CREATE TRIGGER trg_pl_added_open BEFORE INSERT ON pl_added WHEN (SELECT state FROM pl_polls WHERE id = NEW.poll_id) <> 'set'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Voting has been opened. It cannot be changed.::end'); END;

CREATE TABLE pl_voted (
  poll_id  TEXT NOT NULL REFERENCES pl_polls(id),
  flat_key TEXT NOT NULL,
  PRIMARY KEY (poll_id, flat_key)
) WITHOUT ROWID;

CREATE TABLE pl_ballots (
  id           TEXT PRIMARY KEY,
  poll_id      TEXT NOT NULL REFERENCES pl_polls(id),
  question_id  TEXT NOT NULL,
  weight_milli INTEGER NOT NULL CHECK (weight_milli > 0),
  sealed       TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_pl_ballots_poll ON pl_ballots(poll_id, question_id);

CREATE TABLE pl_pdfs (
  id         TEXT PRIMARY KEY,                                           -- a hash of the key in the voter's link
  society_id TEXT NOT NULL,
  sealed     TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_pl_pdfs_expiry ON pl_pdfs(expires_at);

-- the register and the ballot box only grow; rows go only when the whole list is erased
CREATE TRIGGER trg_pl_voted_no_update BEFORE UPDATE ON pl_voted BEGIN SELECT RAISE(ABORT, 'the register is append-only'); END;
CREATE TRIGGER trg_pl_voted_no_delete BEFORE DELETE ON pl_voted
WHEN (SELECT s.erased_at FROM societies s JOIN pl_polls p ON p.society_id = s.id WHERE p.id = OLD.poll_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the register is append-only'); END;
CREATE TRIGGER trg_pl_ballots_no_update BEFORE UPDATE ON pl_ballots BEGIN SELECT RAISE(ABORT, 'ballots are append-only'); END;
CREATE TRIGGER trg_pl_ballots_no_delete BEFORE DELETE ON pl_ballots
WHEN (SELECT s.erased_at FROM societies s JOIN pl_polls p ON p.society_id = s.id WHERE p.id = OLD.poll_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'ballots are append-only'); END;

-- the links mailed for attendance and for the agenda: each carries its own unique ID, kept here only as a hash
CREATE TABLE pl_links (
  link_hash  TEXT PRIMARY KEY,
  society_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('attendance', 'agenda')),
  ref_id     TEXT NOT NULL,                                              -- the attendance session or the meeting
  voter_id   TEXT NOT NULL,
  email      TEXT NOT NULL COLLATE NOCASE,
  sent_at    INTEGER NOT NULL,
  UNIQUE (kind, ref_id, voter_id)
);

CREATE TABLE activity_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,
  society_id TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  email      TEXT NOT NULL DEFAULT '',
  ip         TEXT NOT NULL DEFAULT '',
  status     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_activity_society ON activity_log(society_id, id);
CREATE TRIGGER trg_activity_no_update BEFORE UPDATE ON activity_log BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;
CREATE TRIGGER trg_activity_no_delete BEFORE DELETE ON activity_log
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;
