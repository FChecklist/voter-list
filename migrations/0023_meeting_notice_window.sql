-- Meetings, MT-4 (first slice): the notice window, the record of who was entitled to a notice, and the notice-board record.
-- Dark with the rest of Meetings (nothing answers unless MEETINGS_ENABLED is "1"). Additive only: new nullable columns and two new tables. Apply this before the code is deployed.
-- No law number is written here or in the code: every number is typed by the Organizer in the rules. Old rules (notice_days only) have NULL in the new columns and behave exactly as before.

-- the rules: a latest allowed distance, and how days are counted. NULL day_type = the old way (whole 24-hour days from the moment the notice is sent).
ALTER TABLE mtg_rules ADD COLUMN notice_days_max INTEGER CHECK (notice_days_max IS NULL OR notice_days_max BETWEEN 1 AND 3650);
ALTER TABLE mtg_rules ADD COLUMN day_type TEXT CHECK (day_type IS NULL OR day_type IN ('calendar','clear'));
-- a maximum needs a day type and cannot be below the minimum (ALTER cannot add a table CHECK across columns, so triggers say it)
CREATE TRIGGER trg_mtg_rules_window_insert BEFORE INSERT ON mtg_rules
WHEN NEW.notice_days_max IS NOT NULL AND (NEW.day_type IS NULL OR NEW.notice_days_max < NEW.notice_days)
BEGIN SELECT RAISE(ABORT, 'a latest notice period needs a day type and cannot be below the earliest'); END;
CREATE TRIGGER trg_mtg_rules_window_update BEFORE UPDATE ON mtg_rules
WHEN NEW.notice_days_max IS NOT NULL AND (NEW.day_type IS NULL OR NEW.notice_days_max < NEW.notice_days)
BEGIN SELECT RAISE(ABORT, 'a latest notice period needs a day type and cannot be below the earliest'); END;

-- what the notice of each version stated about the window (NULL for notices sent before this change)
ALTER TABLE mtg_notices ADD COLUMN required_max_days INTEGER;
ALTER TABLE mtg_notices ADD COLUMN day_type TEXT CHECK (day_type IS NULL OR day_type IN ('calendar','clear'));

-- one row for each person entitled to a notice version (everyone on the roll with an e-mail ID at that time). The row holds the voter id only: no name, no e-mail ID.
-- status: not_attempted = Meetings did not try to send (it sends no mail today); sent and failed are for the day a send is built on the existing mail path.
CREATE TABLE mtg_notice_recipients (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  society_id TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  version    INTEGER NOT NULL,
  voter_id   TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'not_attempted' CHECK (status IN ('sent','failed','not_attempted')),
  at         INTEGER NOT NULL,
  UNIQUE (meeting_id, version, voter_id),
  FOREIGN KEY (meeting_id, version) REFERENCES mtg_notices(meeting_id, version)
);
CREATE INDEX idx_mtg_recipients_notice ON mtg_notice_recipients (meeting_id, version, status);
-- who and which notice never change; the status may move once, from not_attempted to sent or failed
CREATE TRIGGER trg_mtg_recipients_update BEFORE UPDATE ON mtg_notice_recipients
WHEN NEW.meeting_id <> OLD.meeting_id OR NEW.version <> OLD.version OR NEW.voter_id <> OLD.voter_id OR NEW.society_id <> OLD.society_id OR OLD.status <> 'not_attempted'
BEGIN SELECT RAISE(ABORT, 'the record of who was entitled to a notice is append-only'); END;
CREATE TRIGGER trg_mtg_recipients_no_delete BEFORE DELETE ON mtg_notice_recipients
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the record of who was entitled to a notice is append-only'); END;

-- "posted on the notice board", recorded by hand: the date and who recorded it
CREATE TABLE mtg_notice_posts (
  id          TEXT PRIMARY KEY,
  society_id  TEXT NOT NULL,
  meeting_id  TEXT NOT NULL,
  version     INTEGER NOT NULL,
  posted_on   TEXT NOT NULL CHECK (posted_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- a date in the list's own time zone
  by_pid      TEXT NOT NULL,                                                                       -- private code of the person who recorded it
  by_email    TEXT NOT NULL COLLATE NOCASE,                                                        -- shown to the team only (masked for a co-organizer), removed when the list is erased
  recorded_at INTEGER NOT NULL,
  FOREIGN KEY (meeting_id, version) REFERENCES mtg_notices(meeting_id, version)
);
CREATE INDEX idx_mtg_posts_notice ON mtg_notice_posts (meeting_id, version);
CREATE TRIGGER trg_mtg_posts_no_update BEFORE UPDATE ON mtg_notice_posts BEGIN SELECT RAISE(ABORT, 'a notice-board record is append-only'); END;
CREATE TRIGGER trg_mtg_posts_no_delete BEFORE DELETE ON mtg_notice_posts
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a notice-board record is append-only'); END;
