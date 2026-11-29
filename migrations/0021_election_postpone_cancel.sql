-- Elections, EL-2: postpone and cancel an election. Dark with the rest of Elections (nothing answers unless ELECTIONS_ENABLED is "1").
--
-- Why there is no new value in `status`: the CHECK on el_elections.status cannot be changed without rebuilding the table (and every table, trigger and
-- foreign key that points at it). That rebuild is the riskiest kind of migration and gains nothing here, so a cancelled election is an election with
-- `cancelled_at` set. The application reads it as the status 'cancelled' (getElection), and the database itself locks it (the triggers below), so a
-- cancelled election cannot be voted in, counted, declared or changed even by a request that read the old status a moment earlier.
--
-- What this adds: a notice version (each postponement is a new one), the cancellation fields, a public record of every schedule change (old and new
-- dates, the reason), and the locks. Nothing here holds personal data. Ballots, the register and receipts are not touched: they stay sealed, valid and append-only.
PRAGMA foreign_keys = ON;

ALTER TABLE el_elections ADD COLUMN notice_version INTEGER NOT NULL DEFAULT 1 CHECK (notice_version >= 1);   -- 1 = the dates as first set; each postponement adds one
ALTER TABLE el_elections ADD COLUMN cancelled_at INTEGER;                                                    -- set once, never cleared: a cancelled election is final
ALTER TABLE el_elections ADD COLUMN cancel_reason TEXT NOT NULL DEFAULT '' CHECK (length(cancel_reason) <= 300);
ALTER TABLE el_elections ADD COLUMN cancelled_from TEXT CHECK (cancelled_from IN ('draft','notice','candidates_final','voting','closed'));
ALTER TABLE el_elections ADD COLUMN cancelled_by TEXT;                                                       -- private code of the person who cancelled

-- every change of the schedule, as the public reads it: the dates before and after (UTC ms, JSON) and the written reason
CREATE TABLE el_schedule (
  election_id TEXT NOT NULL REFERENCES el_elections(id),
  version     INTEGER NOT NULL CHECK (version >= 2),
  ts          INTEGER NOT NULL,
  reason      TEXT NOT NULL CHECK (length(reason) BETWEEN 10 AND 300),
  from_json   TEXT NOT NULL,
  to_json     TEXT NOT NULL,
  audit_seq   INTEGER NOT NULL,
  PRIMARY KEY (election_id, version)
) WITHOUT ROWID;
CREATE TRIGGER trg_el_schedule_no_update BEFORE UPDATE ON el_schedule BEGIN SELECT RAISE(ABORT, 'the schedule record is append-only'); END;
CREATE TRIGGER trg_el_schedule_no_delete BEFORE DELETE ON el_schedule BEGIN SELECT RAISE(ABORT, 'the schedule record is append-only'); END;

-- ---------------------------------------------------------------- the rules stay fixed after the notice; the dates may move only by a postponement (a new notice version)
DROP TRIGGER trg_el_rules_frozen;
CREATE TRIGGER trg_el_rules_frozen BEFORE UPDATE OF society_id, title, term, mode, weighting, nota, random_order, uncontested, tie_rule, appeal_hours, challenge_hours, seal_salt, attendance_session_id, created_by, created_at ON el_elections
WHEN OLD.status <> 'draft'
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rules are fixed. They cannot change after the notice is out.::end'); END;

-- nominations open / close and the last time to withdraw: only before the final candidate list, and only with a new notice version
CREATE TRIGGER trg_el_schedule_early BEFORE UPDATE OF nominations_open_at, nominations_close_at, withdrawal_close_at ON el_elections
WHEN OLD.status <> 'draft'
 AND (NEW.nominations_open_at <> OLD.nominations_open_at OR NEW.nominations_close_at <> OLD.nominations_close_at OR NEW.withdrawal_close_at <> OLD.withdrawal_close_at)
 AND NOT (OLD.status = 'notice' AND NEW.notice_version = OLD.notice_version + 1)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rules are fixed. The nomination dates can change only by a postponement before the final candidate list.::end'); END;
-- voting opens: only before voting has opened, and only with a new notice version
CREATE TRIGGER trg_el_schedule_open BEFORE UPDATE OF voting_open_at ON el_elections
WHEN OLD.status <> 'draft' AND NEW.voting_open_at <> OLD.voting_open_at
 AND NOT (OLD.status IN ('notice','candidates_final') AND NEW.notice_version = OLD.notice_version + 1)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The voting start can change only by a postponement before voting has opened.::end'); END;

-- voting closes: before voting opens it moves freely (a postponement); while voting it moves only later (an extension or a postponement); afterwards never
DROP TRIGGER trg_el_voting_end_later;
CREATE TRIGGER trg_el_voting_end_later BEFORE UPDATE OF voting_close_at ON el_elections
WHEN OLD.status <> 'draft' AND NEW.voting_close_at <> OLD.voting_close_at
 AND ( OLD.status IN ('closed','counted','declared')
    OR (OLD.status = 'voting' AND NEW.voting_close_at < OLD.voting_close_at)
    OR (OLD.status IN ('notice','candidates_final') AND NEW.notice_version <> OLD.notice_version + 1) )
BEGIN SELECT RAISE(ABORT, 'guard_failed:The voting time can be made longer while voting is on, and moved only by a postponement before it opens. It is never shorter once voting has opened.::end'); END;

-- a postponement is a new notice version, one at a time
CREATE TRIGGER trg_el_notice_version BEFORE UPDATE OF notice_version ON el_elections
WHEN NEW.notice_version <> OLD.notice_version AND (NEW.notice_version <> OLD.notice_version + 1 OR OLD.status IN ('closed','counted','declared'))
BEGIN SELECT RAISE(ABORT, 'guard_failed:A postponement is not possible at this stage of the election.::end'); END;

-- ---------------------------------------------------------------- cancelling: allowed before a count, once, and then nothing changes
CREATE TRIGGER trg_el_cancel_from BEFORE UPDATE OF cancelled_at ON el_elections
WHEN NEW.cancelled_at IS NOT OLD.cancelled_at
 AND (OLD.cancelled_at IS NOT NULL OR OLD.status IN ('counted','declared') OR NEW.cancelled_at IS NULL OR NEW.cancelled_from IS NOT OLD.status OR length(NEW.cancel_reason) < 10)
BEGIN SELECT RAISE(ABORT, 'guard_failed:This election cannot be cancelled at this stage, or it is already cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_final BEFORE UPDATE ON el_elections
WHEN OLD.cancelled_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled. Nothing in it can change.::end'); END;

-- nothing is added to a cancelled election: no vote, ballot, receipt, count, challenge, code, ticket or nomination
CREATE TRIGGER trg_el_cancelled_no_voted     BEFORE INSERT ON el_voted       WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_ballots   BEFORE INSERT ON el_ballots     WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_receipts  BEFORE INSERT ON el_receipts    WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_counts    BEFORE INSERT ON el_counts      WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_challenge BEFORE INSERT ON el_challenges  WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_codes     BEFORE INSERT ON el_codes       WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_tickets   BEFORE INSERT ON el_tickets     WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
CREATE TRIGGER trg_el_cancelled_no_noms      BEFORE INSERT ON el_nominations WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;
