-- Meetings, MT-2 (first slice): OPEN (named, not secret) electronic votes on a motion, by signed-in members on the final voter list.
-- Dark with the rest of Meetings (nothing answers unless MEETINGS_ENABLED is "1"). Additive only: new columns with defaults and two new tables. Apply this before the code is deployed.
-- Not in this slice: secret ballots, proxy votes, offline sealed ballots, recorded vote on request. A motion marked as needing a secret ballot is refused an open vote.

-- a motion can be marked, when it is moved, as one the bye-laws say must be a secret ballot (0 for every motion moved before this change)
ALTER TABLE mtg_motions ADD COLUMN secrecy_required INTEGER NOT NULL DEFAULT 0 CHECK (secrecy_required IN (0, 1));

-- a result is either typed (a show of hands counted by people) or counted from the recorded votes; the weights are the sums of the voters' weights, in thousandths
ALTER TABLE mtg_results ADD COLUMN basis TEXT NOT NULL DEFAULT 'typed' CHECK (basis IN ('typed', 'counted'));
ALTER TABLE mtg_results ADD COLUMN for_weight_milli INTEGER;
ALTER TABLE mtg_results ADD COLUMN against_weight_milli INTEGER;
ALTER TABLE mtg_results ADD COLUMN abstain_weight_milli INTEGER;

-- one vote for a motion, at most one; it is pinned to the final voter list that was newest when it was opened
CREATE TABLE mtg_votes (
  motion_id       TEXT PRIMARY KEY REFERENCES mtg_motions(id),
  society_id      TEXT NOT NULL,
  meeting_id      TEXT NOT NULL,
  pub_id          TEXT NOT NULL,                                   -- the final voter list the right to vote is read from
  weight_mode     TEXT NOT NULL CHECK (weight_mode IN ('equal', 'unequal')),
  state           TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'void')),
  quorum_eligible INTEGER NOT NULL,
  quorum_required INTEGER NOT NULL,
  quorum_present  INTEGER NOT NULL,
  opened_by       TEXT NOT NULL,                                   -- private code, never an e-mail ID
  opened_at       INTEGER NOT NULL,
  closed_by       TEXT,
  closed_at       INTEGER,
  FOREIGN KEY (society_id, meeting_id) REFERENCES mtg_meetings(society_id, id)
);
-- one motion open at a time in a meeting: the database says so, not only the code
CREATE UNIQUE INDEX uq_mtg_votes_one_open ON mtg_votes (meeting_id) WHERE state = 'open';
-- an open vote can only be closed or voided, once; nothing else about it changes
CREATE TRIGGER trg_mtg_votes_update BEFORE UPDATE ON mtg_votes
WHEN OLD.state <> 'open' OR NEW.state = 'open' OR NEW.motion_id <> OLD.motion_id OR NEW.meeting_id <> OLD.meeting_id OR NEW.pub_id <> OLD.pub_id OR NEW.weight_mode <> OLD.weight_mode OR NEW.opened_at <> OLD.opened_at
BEGIN SELECT RAISE(ABORT, 'a vote is opened once and closed once'); END;
CREATE TRIGGER trg_mtg_votes_no_delete BEFORE DELETE ON mtg_votes
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a vote is never deleted'); END;

-- the votes themselves: named, final, one for each person on the list (roll_row_id is the line of the final list) and motion
CREATE TABLE mtg_vote_cast (
  motion_id   TEXT NOT NULL REFERENCES mtg_votes(motion_id),
  roll_row_id INTEGER NOT NULL,
  society_id  TEXT NOT NULL,
  way         TEXT NOT NULL CHECK (way IN ('for', 'against', 'abstain')),
  weight_milli INTEGER NOT NULL CHECK (weight_milli >= 0),
  voter_pid   TEXT NOT NULL,                                       -- private code of the person who voted
  voted_at    INTEGER NOT NULL,
  nonce       TEXT NOT NULL,                                       -- random; kept here only; the signed entry of the vote holds just the commitment, and the closing entry reveals the nonce
  commitment  TEXT NOT NULL,                                       -- sha256 over motion, line, choice, weight and nonce
  PRIMARY KEY (motion_id, roll_row_id)
);
-- a vote can be put in only while the vote is open
CREATE TRIGGER trg_mtg_vote_cast_open BEFORE INSERT ON mtg_vote_cast
WHEN NOT EXISTS (SELECT 1 FROM mtg_votes WHERE motion_id = NEW.motion_id AND state = 'open')
BEGIN SELECT RAISE(ABORT, 'this vote is not open'); END;
CREATE TRIGGER trg_mtg_vote_cast_no_update BEFORE UPDATE ON mtg_vote_cast BEGIN SELECT RAISE(ABORT, 'a vote is final'); END;
CREATE TRIGGER trg_mtg_vote_cast_no_delete BEFORE DELETE ON mtg_vote_cast
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a vote is final'); END;

-- an amendment (and an amendment of an amendment) of a secret-ballot motion is a secret-ballot motion too; the flag is fixed once the motion is moved
CREATE TRIGGER trg_mtg_motions_secret_inherited BEFORE INSERT ON mtg_motions
WHEN NEW.amends_motion_id IS NOT NULL AND NEW.secrecy_required <> (SELECT secrecy_required FROM mtg_motions WHERE id = NEW.amends_motion_id)
BEGIN SELECT RAISE(ABORT, 'an amendment keeps the secret-ballot flag of the motion it amends'); END;
CREATE TRIGGER trg_mtg_motions_secret_fixed BEFORE UPDATE ON mtg_motions
WHEN NEW.secrecy_required <> OLD.secrecy_required
BEGIN SELECT RAISE(ABORT, 'the secret-ballot flag of a motion cannot be changed'); END;
-- no new amendment while the motion it amends has its vote open
CREATE TRIGGER trg_mtg_motions_no_amend_while_voting BEFORE INSERT ON mtg_motions
WHEN NEW.amends_motion_id IS NOT NULL AND EXISTS (SELECT 1 FROM mtg_votes WHERE motion_id = NEW.amends_motion_id AND state = 'open')
BEGIN SELECT RAISE(ABORT, 'the vote of the motion is open: no new amendment'); END;
-- a vote is never opened for a secret-ballot motion, nor while an amendment is pending, and never closed (counted) while one is pending
CREATE TRIGGER trg_mtg_votes_not_secret BEFORE INSERT ON mtg_votes
WHEN (SELECT secrecy_required FROM mtg_motions WHERE id = NEW.motion_id) = 1
BEGIN SELECT RAISE(ABORT, 'a secret-ballot motion cannot have an open vote'); END;
CREATE TRIGGER trg_mtg_votes_amendments_first_open BEFORE INSERT ON mtg_votes
WHEN EXISTS (SELECT 1 FROM mtg_motions WHERE amends_motion_id = NEW.motion_id AND status = 'moved')
BEGIN SELECT RAISE(ABORT, 'amendments are decided before the motion'); END;
CREATE TRIGGER trg_mtg_votes_amendments_first_close BEFORE UPDATE ON mtg_votes
WHEN NEW.state = 'closed' AND EXISTS (SELECT 1 FROM mtg_motions WHERE amends_motion_id = OLD.motion_id AND status = 'moved')
BEGIN SELECT RAISE(ABORT, 'amendments are decided before the motion'); END;
