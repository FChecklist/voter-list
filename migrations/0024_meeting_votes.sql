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
