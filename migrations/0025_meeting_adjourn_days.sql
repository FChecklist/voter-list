-- Meetings, MT-5: adjourn with a new date, resume with a written reason, the sitting counter, the public change log, and what happens to an open vote.
-- Dark with the rest of Meetings (nothing answers unless MEETINGS_ENABLED is "1"). Additive only: new nullable columns, one column with a default, two new tables, triggers. Apply this before the code is deployed.
-- No law number is written here or in the code: the days are typed by the Organizer in the rules. A rule without them (every rule made before this change) behaves exactly as before.
-- Not in this change: carrying a vote or a proxy given before a meeting over to the adjourned sitting. See docs/MEETINGS.md (open item, verify with a local lawyer).

-- the rules: least days of notice of the new date given when a meeting is adjourned to a date, and least days between the adjournment and the sitting that follows; counted like the notice window (the rule's own day type)
ALTER TABLE mtg_rules ADD COLUMN renotice_days INTEGER CHECK (renotice_days IS NULL OR renotice_days BETWEEN 0 AND 3650);
ALTER TABLE mtg_rules ADD COLUMN reconvene_days INTEGER CHECK (reconvene_days IS NULL OR reconvene_days BETWEEN 0 AND 3650);

-- the meeting: which sitting it is at (1 for every meeting made before this change), and the date it was adjourned to, if one was given
ALTER TABLE mtg_meetings ADD COLUMN sitting INTEGER NOT NULL DEFAULT 1 CHECK (sitting >= 1);
ALTER TABLE mtg_meetings ADD COLUMN adjourned_to INTEGER;

-- the public change log keeps postponing and cancelling in the notices (they have always been there); this table adds adjourning and resuming
CREATE TABLE mtg_changes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  society_id TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('adjourned', 'resumed')),
  old_at     INTEGER NOT NULL,                                     -- the date the meeting stood at
  new_at     INTEGER,                                              -- the new date (NULL when adjourned with no date)
  reason     TEXT NOT NULL CHECK (length(reason) >= 3),
  sitting    INTEGER NOT NULL CHECK (sitting >= 1),                -- the sitting the change ended (adjourned) or began (resumed)
  votes_voided INTEGER NOT NULL DEFAULT 0 CHECK (votes_voided >= 0),   -- how many open votes were ended without a count by this change
  at         INTEGER NOT NULL,
  by_pid     TEXT NOT NULL,                                        -- private code, never an e-mail ID
  FOREIGN KEY (society_id, meeting_id) REFERENCES mtg_meetings(society_id, id)
);
CREATE INDEX idx_mtg_changes_meeting ON mtg_changes (meeting_id, id);
CREATE TRIGGER trg_mtg_changes_no_update BEFORE UPDATE ON mtg_changes BEGIN SELECT RAISE(ABORT, 'the change log is never edited'); END;
CREATE TRIGGER trg_mtg_changes_no_delete BEFORE DELETE ON mtg_changes
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the change log is never deleted'); END;

-- the attendance session each ended sitting used, so a later sitting can never count the same people again
CREATE TABLE mtg_sittings (
  meeting_id            TEXT NOT NULL,
  society_id            TEXT NOT NULL,
  sitting               INTEGER NOT NULL CHECK (sitting >= 1),
  attendance_session_id TEXT NOT NULL,
  recorded_at           INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, sitting),
  FOREIGN KEY (society_id, meeting_id) REFERENCES mtg_meetings(society_id, id)
);
CREATE TRIGGER trg_mtg_sittings_no_update BEFORE UPDATE ON mtg_sittings BEGIN SELECT RAISE(ABORT, 'a sitting record is final'); END;
CREATE TRIGGER trg_mtg_sittings_no_delete BEFORE DELETE ON mtg_sittings
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a sitting record is final'); END;
-- the attendance session of an earlier sitting cannot be linked to a later sitting
CREATE TRIGGER trg_mtg_meetings_session_once BEFORE UPDATE OF attendance_session_id ON mtg_meetings
WHEN NEW.attendance_session_id IS NOT NULL AND EXISTS (SELECT 1 FROM mtg_sittings WHERE meeting_id = NEW.id AND attendance_session_id = NEW.attendance_session_id AND sitting < NEW.sitting)
BEGIN SELECT RAISE(ABORT, 'the attendance of an earlier sitting cannot count for this sitting'); END;

-- an open vote is ended (voided, no count) before the meeting stops being open or its date changes; the database refuses anything else
CREATE TRIGGER trg_mtg_meetings_no_open_vote BEFORE UPDATE OF status, starts_at ON mtg_meetings
WHEN (NEW.status <> 'open' OR NEW.starts_at <> OLD.starts_at) AND EXISTS (SELECT 1 FROM mtg_votes WHERE meeting_id = OLD.id AND state = 'open')
BEGIN SELECT RAISE(ABORT, 'a vote is open: end it first'); END;
