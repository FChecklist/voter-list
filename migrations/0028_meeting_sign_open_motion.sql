-- Meetings, MT-8 (follow-up): a result with a motion still open (status 'moved') is never asked for signing and never made FINAL.
-- Why: once a request is FINAL the database refuses every change to the motions, so a motion left open could never be decided or withdrawn and the meeting could never be closed.
-- Additive only: triggers, no new table or column. Apply it before the code. Until it is applied the code still refuses asking while a motion is open; only the database's own second check is missing.
-- It also adds the meeting's own fields that feed the fingerprint (number, title, type, start time) to what is frozen once a request is FINAL.
-- This is an e-mail code confirmation. Whether it counts as a legal signature is to be verified with a local lawyer.

-- no request while a motion of the meeting is open
CREATE TRIGGER trg_mtg_sign_open_motion_request BEFORE INSERT ON mtg_sign_requests
WHEN EXISTS (SELECT 1 FROM mtg_motions WHERE meeting_id = NEW.meeting_id AND status = 'moved')
BEGIN SELECT RAISE(ABORT, 'a motion is still open: the result cannot be asked for signing'); END;
-- no signature while a motion of the meeting is open (a request made before this migration may be in that state)
CREATE TRIGGER trg_mtg_sign_open_motion_row BEFORE INSERT ON mtg_sign_rows
WHEN NEW.action = 'sign' AND EXISTS (SELECT 1 FROM mtg_motions WHERE meeting_id = (SELECT meeting_id FROM mtg_sign_requests WHERE id = NEW.request_id) AND status = 'moved')
BEGIN SELECT RAISE(ABORT, 'a motion is still open: the signature is refused'); END;
-- and the FINAL mark itself, for any other writer
CREATE TRIGGER trg_mtg_sign_open_motion_final BEFORE UPDATE ON mtg_sign_requests
WHEN NEW.status = 'FINAL' AND OLD.status <> 'FINAL' AND EXISTS (SELECT 1 FROM mtg_motions WHERE meeting_id = OLD.meeting_id AND status = 'moved')
BEGIN SELECT RAISE(ABORT, 'a motion is still open: it cannot become final'); END;

-- once final, the meeting's own fields of the fingerprint are fixed too (id, society and number included; status and closing stay free so the meeting can be closed)
CREATE TRIGGER trg_mtg_sign_final_meetings_upd BEFORE UPDATE ON mtg_meetings
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = OLD.id AND status = 'FINAL')
  AND (NEW.number <> OLD.number OR NEW.title <> OLD.title OR NEW.meeting_type <> OLD.meeting_type OR NEW.starts_at <> OLD.starts_at OR NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id)
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
